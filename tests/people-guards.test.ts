import { beforeEach, describe, expect, it, vi } from "vitest";

/** Someone a founder lets manage people still can't raise their own access, or touch a founder. */

const h = vi.hoisted(() => ({ actor: {} as Record<string, unknown>, target: {} as Record<string, unknown>, saved: 0, signedOut: 0 }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ refresh: () => {} }));
vi.mock("@/lib/auth/current-user", () => ({ requireUser: async () => h.actor }));
vi.mock("@/lib/audit", () => ({ audit: async () => {} }));
vi.mock("@/lib/notifications", () => ({ notify: async () => {} }));
vi.mock("@/lib/work-report", () => ({ fileReportOnOffboarding: async () => {} }));
vi.mock("@/lib/offboarding", () => ({ closeOutAfterLeaving: async () => {} }));
vi.mock("@/lib/placement", () => ({ placementProblem: async () => null }));
vi.mock("@/lib/reporting", () => ({ reportingEdges: async () => [] }));
vi.mock("@/lib/accounts", () => ({ AccountError: class extends Error {}, createAccount: vi.fn(), setPassword: vi.fn() }));
vi.mock("@/lib/db", () => ({
  db: {
    user: { findUnique: async () => h.target, count: async () => 1, update: () => h.saved++ },
    additionalManager: { deleteMany: () => {} },
    session: { deleteMany: async () => (h.signedOut++, { count: 1 }) },
    $transaction: async (x: unknown[]) => x,
  },
}));

const { updateMember, revokeMemberSessions } = await import("@/actions/people");

const person = { id: "u1", firstName: "Priya", lastName: "M", role: "EMPLOYEE", status: "ACTIVE", lastDay: null, canAssignTasks: false, canManageOrg: false, canManagePeople: true };
const input = { role: "EMPLOYEE" as const, title: "", departmentId: null, managerId: null, status: "ACTIVE" as const, canAssignTasks: false, canManageOrg: false, canManagePeople: true };

describe("people admins", () => {
  beforeEach(() => Object.assign(h, { actor: person, target: person, saved: 0, signedOut: 0 }));

  it("can't give themselves more access", async () => {
    expect(await updateMember("u1", { ...input, canManageOrg: true })).toMatchObject({ ok: false });
    expect(h.saved).toBe(0);
  });
  it("can still edit their own title, and other people's access", async () => {
    expect(await updateMember("u1", { ...input, title: "HR" })).toMatchObject({ ok: true });
    h.target = { ...person, id: "u2", canManagePeople: false };
    expect(await updateMember("u2", { ...input, canManageOrg: true, canManagePeople: false })).toMatchObject({ ok: true });
  });
  it("can't sign a founder out; a founder can", async () => {
    h.target = { ...person, id: "u3", role: "FOUNDER" };
    expect(await revokeMemberSessions("u3")).toMatchObject({ ok: false });
    expect(h.signedOut).toBe(0);
    h.actor = { ...person, id: "u4", role: "FOUNDER" };
    expect(await revokeMemberSessions("u3")).toMatchObject({ ok: true });
  });
});
