import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));
const getCurrentUser = vi.fn();
vi.mock("@/lib/auth/current-user", () => ({ getCurrentUser: () => getCurrentUser() }));

const { GET: launch } = await import("@/app/launch/crm/route");
const { GET: access } = await import("@/app/api/crm-access/route");

const user = (over: Record<string, unknown> = {}) => ({
  employeeCode: "FR-0042",
  firstName: "Dana",
  lastName: "Ross",
  role: "EMPLOYEE",
  status: "ACTIVE",
  mustChangePassword: false,
  department: { name: "Founder's Office" },
  ...over,
});
const payload = (ticket: string) => JSON.parse(Buffer.from(ticket.split(".")[0], "base64url").toString("utf8"));
const open = () => launch(new NextRequest("https://workspace.example.com/launch/crm"));
const menu = async () => (await (await access()).json()).access;

const crm = vi.fn();
const answers = (body: unknown, status = 200) => crm.mockImplementation(async () => new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  process.env.FOCUS_REALM_HUB_SECRET = "test-hub-secret";
  process.env.CRM_ORIGIN = "http://crm.internal";
  crm.mockReset();
  getCurrentUser.mockReset();
  vi.stubGlobal("fetch", crm);
});
afterEach(() => {
  delete process.env.FOCUS_REALM_HUB_SECRET;
  delete process.env.CRM_ORIGIN;
  vi.unstubAllGlobals();
});

describe("who can open the Sales CRM", () => {
  it("lets in someone outside Sales whom a founder added in the CRM", async () => {
    getCurrentUser.mockResolvedValue(user());
    answers({ access: true });
    expect(await menu()).toBe(true);
    const res = await open();
    const to = new URL(res.headers.get("location")!);
    expect(to.pathname).toBe("/crm/sso");
    expect(payload(to.searchParams.get("launch")!)).toMatchObject({ app: "crm", sub: "FR-0042" });
    const [url, init] = crm.mock.calls[0];
    expect(url).toBe("http://crm.internal/api/auth/access");
    expect(payload(JSON.parse(init.body).ticket)).toMatchObject({ app: "crm-access", sub: "FR-0042" });
  });

  it("keeps out everyone else", async () => {
    getCurrentUser.mockResolvedValue(user());
    answers({ access: false });
    expect(await menu()).toBe(false);
    expect((await open()).status).toBe(403);
  });

  it("never treats silence or an error as a yes", async () => {
    getCurrentUser.mockResolvedValue(user());
    for (const fail of [() => answers({ error: "x" }, 500), () => answers({ access: "yes" }), () => crm.mockRejectedValue(new Error("refused"))]) {
      fail();
      expect(await menu()).toBeNull();
      const res = await open();
      expect(res.status).toBe(503);
      expect(res.headers.get("location")).toBeNull();
    }
  });

  it("still opens for founders and Sales without asking", async () => {
    for (const over of [{ role: "FOUNDER" }, { department: { name: "Business Development" } }]) {
      getCurrentUser.mockResolvedValue(user(over));
      expect(await menu()).toBe(true);
      expect(new URL((await open()).headers.get("location")!).pathname).toBe("/crm/sso");
    }
    expect(crm).not.toHaveBeenCalled();
  });

  it("needs a Workspace sign-in", async () => {
    getCurrentUser.mockResolvedValue(null);
    expect((await access()).status).toBe(401);
    expect(new URL((await open()).headers.get("location")!).pathname).toBe("/login");
  });
});
