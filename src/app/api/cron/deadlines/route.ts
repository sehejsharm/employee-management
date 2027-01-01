import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { config } from "@/lib/env";
import { syncAllDeadlineAlerts } from "@/lib/notifications";
import { fileDueLastDayReports } from "@/lib/work-report";
import { materializeTaskSeries } from "@/lib/task-series";
import { moveFilesToCloud } from "@/lib/storage-move";

export const dynamic = "force-dynamic";

function authorised(request: NextRequest) {
  const secret = config.cronSecret();
  if (!secret) return false;
  const header = request.headers.get("authorization") ?? "";
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Sweeps every open task and files due-soon / overdue reminders for everyone,
 * so people who aren't signed in still find them waiting. Idempotent — run it
 * as often as you like (Vercel Cron, GitHub Actions, any scheduler).
 * Also files the work report of anyone whose last day is today.
 */
export async function GET(request: NextRequest) {
  if (!authorised(request)) return NextResponse.json({ ok: false, error: "Unauthorised." }, { status: 401 });
  // Each step runs whatever happens to the others, and a failure is reported, so the scheduler tries again.
  let ok = true;
  const failed = (what: string) => (e: unknown) => {
    console.error(`${what} failed`, e);
    ok = false;
    return 0;
  };
  const repeating = await materializeTaskSeries().catch(failed("repeating tasks"));
  const created = await syncAllDeadlineAlerts().catch(failed("deadline reminders"));
  const reports = await fileDueLastDayReports(config.timeZone()).catch(failed("last-day reports"));
  // Once Cloudflare R2 is set up, files still kept in the database move across a batch a day.
  const files = await moveFilesToCloud(100).catch((e) => {
    console.error("moving files to cloud storage failed", e);
    return { moved: 0, failed: 0 };
  });
  return NextResponse.json({ ok, created, reports, repeating, files, at: new Date().toISOString() }, { status: ok ? 200 : 500 });
}
