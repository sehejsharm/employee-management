import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { config as appConfig } from "@/lib/env";
import { crmAccess } from "@/lib/hub/crm-access";
import { forbiddenPage } from "@/lib/hub/forbidden-page";
import { signLaunchTicket } from "@/lib/hub/ticket";

export const dynamic = "force-dynamic";

/**
 * The single Focus Realm website: hands off a signed-in founder, Sales
 * teammate or anyone a founder has added in the CRM's People & Access to the
 * Sales CRM with a short-lived launch ticket in place of its own login. The app switcher is the only link here — this route re-checks
 * access itself, since hiding a link is never the protection.
 */
export async function GET(request: NextRequest) {
  const to = (path: string) => NextResponse.redirect(new URL(path, request.url), { headers: { "Cache-Control": "no-store" } });

  const crmOrigin = appConfig.crmOrigin();
  const secret = appConfig.hubSecret();
  if (!crmOrigin || !secret) {
    return new NextResponse(forbiddenPage("The Sales CRM isn't set up for this Workspace."), {
      status: 403,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  const user = await getCurrentUser();
  if (!user) return to(`/login?next=${encodeURIComponent("/launch/crm")}`);
  if (user.mustChangePassword) return to("/welcome");

  const access = await crmAccess(user);
  if (!access) {
    const message =
      access === null
        ? "The Sales CRM didn't answer. Try again in a minute."
        : "The Sales CRM is for the sales team and people a founder has added. Ask a founder to add you in the CRM's People & Access.";
    return new NextResponse(forbiddenPage(message), {
      status: access === null ? 503 : 403,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  const ticket = signLaunchTicket(secret, "crm", {
    employeeCode: user.employeeCode,
    name: `${user.firstName} ${user.lastName}`,
    role: user.role,
  });
  return to(`/crm/sso?launch=${encodeURIComponent(ticket)}`);
}
