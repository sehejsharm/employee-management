import "server-only";
import { config as appConfig } from "@/lib/env";
import { isFounder, isSalesDepartment, type Actor } from "@/lib/permissions";
import { signLaunchTicket } from "./ticket";

type Person = Parameters<typeof isFounder>[0] & {
  employeeCode: string;
  firstName: string;
  lastName: string;
  role: Actor["role"];
  department: { name: string } | null;
};

/** Founders and Sales can always open the CRM; anyone else needs a login there. */
export const crmByRole = (user: Person) => isFounder(user) || isSalesDepartment(user);

/**
 * Whether this person may open the Sales CRM. A founder can add anyone in the
 * CRM's People & Access, whatever their department, so for everyone outside
 * Sales the CRM itself is asked. null means it didn't answer (it may still be
 * starting), which never counts as a yes.
 */
export async function crmAccess(user: Person, timeoutMs = 5000): Promise<boolean | null> {
  const origin = appConfig.crmOrigin();
  const secret = appConfig.hubSecret();
  if (!origin || !secret) return false;
  if (crmByRole(user)) return true;
  const ticket = signLaunchTicket(secret, "crm-access", {
    employeeCode: user.employeeCode,
    name: `${user.firstName} ${user.lastName}`,
    role: user.role,
  });
  try {
    const res = await fetch(`${origin}/api/auth/access`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticket }),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const { access } = (await res.json()) as { access?: unknown };
    return typeof access === "boolean" ? access : null;
  } catch {
    return null;
  }
}
