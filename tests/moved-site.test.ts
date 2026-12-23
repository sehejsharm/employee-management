import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";

const OLD = "https://old.example";
const NEW = "https://focus-realm-962169664208.asia-southeast1.run.app";
const visit = (path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
  proxy(new NextRequest(`${OLD}${path}`, init));

describe("the old Workspace address", () => {
  beforeEach(() => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("FOCUS_REALM_HUB_SECRET", "s".repeat(40));
    vi.stubEnv("MAILMERGE_ORIGIN", "https://mail.example");
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(["/", "/login", "/tasks/abc?tab=files", "/hr/invite-token", "/crm", "/mail/unsubscribe?t=1", "//evil.example/x"])("sends a visit to %s to the same page on the new site", (path) => {
    const res = visit(path, { headers: { "sec-fetch-mode": "navigate", cookie: "fr_session=x" } });
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(NEW + path);
  });

  it("moves visitors whose browser doesn't say what the request is for", () => {
    expect(visit("/mail/unsubscribe?t=1").headers.get("location")).toBe(`${NEW}/mail/unsubscribe?t=1`);
  });

  it("still delivers one-click unsubscribes and an open tab's background requests", () => {
    for (const res of [visit("/mail/unsubscribe?t=1", { method: "POST" }), visit("/mail/api/lists", { headers: { "sec-fetch-mode": "cors" } })]) {
      expect(res.headers.get("location")).toBeNull();
      expect(res.headers.get("x-middleware-rewrite")).toContain("https://mail.example/");
    }
  });

  it("does nothing on the new site or on previews", () => {
    for (const env of ["", "preview"]) {
      vi.stubEnv("VERCEL_ENV", env);
      expect(visit("/login").headers.get("location")).toBeNull();
    }
  });
});
