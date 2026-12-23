/**
 * TEMPORARY: run once in Google Cloud Shell to connect Mail Merge to this site,
 * then delete this file.
 *
 *   1. Works out the shared secret from SITE_SETTINGS.
 *   2. Hands it to Mail Merge's Vercel project, with this site's address, and redeploys it.
 *   3. Adds Mail Merge's address to SITE_SETTINGS and restarts the site.
 *   4. Checks that Mail Merge answers at /mail.
 *
 * Sign in first with: npx vercel@68.0.0 login
 * The secret goes from one program to the other and is never printed.
 */
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const PROJECT = "focus-realm-518514";
const SITE = process.env.SITE_ORIGIN || "https://focus-realm-962169664208.asia-southeast1.run.app";
const MAIL = process.env.MAIL_ORIGIN || "https://mailmerge-fr.vercel.app";
// node connect-mail.mjs <Vercel team> <Vercel project>
const [TEAM, MAIL_PROJECT = "mailmerge-fr"] = process.argv.slice(2);
const VERCEL = "vercel@68.0.0";

const run = (file, args, input) => execFileSync(file, args, { input, encoding: "utf8", stdio: ["pipe", "pipe", "inherit"] });
const gcloud = (args, input) => run("gcloud", [...args, `--project=${PROJECT}`], input);
const folder = mkdtempSync(path.join(tmpdir(), "mail-")); // where the Vercel tool notes which project it is on
const vercel = (args, input) => run("npx", ["--yes", VERCEL, ...args, `--cwd=${folder}`, ...(TEAM ? [`--scope=${TEAM}`] : [])], input);

async function mode() {
  const res = await fetch(`${SITE}/mail/api/auth/mode`, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
  const body = await res.json().catch(() => null);
  return res.ok && body?.data?.hub === true && body.data.hubUrl === SITE;
}

async function main() {
  const block = gcloud(["secrets", "versions", "access", "latest", "--secret=SITE_SETTINGS"]);
  const setting = (name) => block.match(new RegExp(`^${name}=(["']?)(.*)\\1$`, "m"))?.[2].trim();
  const siteSecret = setting("SITE_SECRET");
  // The same rule as server.mjs.
  const secret = setting("HUB_SECRET") || (siteSecret && createHmac("sha256", siteSecret).update("focus-realm:hub").digest("hex"));
  if (!secret) throw new Error("SITE_SETTINGS has no SITE_SECRET");

  console.log("Updating Mail Merge's settings on Vercel...");
  vercel(["link", "--yes", `--project=${MAIL_PROJECT}`]);
  const values = { FOCUS_REALM_HUB_SECRET: secret, FOCUS_REALM_HUB_URL: SITE, PUBLIC_URL: `${SITE}/mail`, VITE_BASE_PATH: "/mail/" };
  for (const [name, value] of Object.entries(values)) {
    vercel(["env", "add", name, "--environment=production", "--force", "--yes", value === secret ? "--sensitive" : "--no-sensitive"], value);
    console.log(`  ${name} saved`);
  }
  console.log("Rebuilding Mail Merge (a few minutes)...");
  vercel(["redeploy", MAIL]);

  if (setting("WORKSPACE_MAILMERGE_ORIGIN") !== MAIL) {
    console.log("Adding Mail Merge to the site...");
    let next = block.replace(/^WORKSPACE_MAILMERGE_ORIGIN=.*\n?/gm, "");
    if (!next.endsWith("\n")) next += "\n";
    gcloud(["secrets", "versions", "add", "SITE_SETTINGS", "--data-file=-"], `${next}WORKSPACE_MAILMERGE_ORIGIN="${MAIL}"\n`);
    gcloud(["run", "services", "update", "focus-realm", "--region=asia-southeast1", "--update-secrets=SITE_SETTINGS=SITE_SETTINGS:latest", `--update-labels=settings=${Date.now()}`, "--quiet"]);
  }

  for (let i = 0; i < 12; i++) {
    if (await mode().catch(() => false)) return console.log("Done. Mail Merge opens from the Workspace.");
    await new Promise((r) => setTimeout(r, 5_000));
  }
  throw new Error("Both sides are set, but Mail Merge doesn't answer at /mail yet");
}

main().catch((e) => {
  console.error(`STOPPED: ${e.message.split("\n")[0]}`);
  process.exitCode = 1;
});
