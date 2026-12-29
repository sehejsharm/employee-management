import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { crmAccess } from "@/lib/hub/crm-access";

export const dynamic = "force-dynamic";

/** For the app switcher: may the signed-in person open the Sales CRM? null = the CRM hasn't answered yet, ask again. */
export async function GET() {
  const user = await getCurrentUser();
  const headers = { "Cache-Control": "no-store" };
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401, headers });
  return NextResponse.json({ access: await crmAccess(user) }, { headers });
}
