import { NextResponse } from "next/server";
import { exportSettings } from "@/lib/settings-transfer";

export const dynamic = "force-dynamic";

/** TEMPORARY: see settings-transfer. Everything returned is encrypted. */
export function GET() {
  const sealed = exportSettings();
  const headers = { "Cache-Control": "no-store" };
  return sealed ? NextResponse.json(sealed, { headers }) : NextResponse.json({ error: "Not found" }, { status: 404, headers });
}
