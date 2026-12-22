/**
 * TEMPORARY: run once in Google Cloud Shell to fill the SITE_SETTINGS secret
 * from the three live Vercel apps, then delete it with their
 * /api/cron/settings-export pages.
 *
 * Fetches each app's encrypted settings, unlocks them with SITE_IMPORT_KEY,
 * saves them as a new version of SITE_SETTINGS and restarts the site. Values
 * stay in memory: only names are printed and nothing is written to disk.
 */
import { execFileSync } from "node:child_process";
import { createDecipheriv, privateDecrypt, randomBytes } from "node:crypto";

const PROJECT = "focus-realm-518514";
const REGION = "asia-southeast1";
const SERVICE = "focus-realm";
const SOURCES = [
  { app: "workspace", prefix: "WORKSPACE_", origin: process.env.WORKSPACE_ORIGIN || "https://employee-management-sigma-sable.vercel.app" },
  { app: "hr", prefix: "HR_", origin: process.env.HR_ORIGIN || "https://focusrealmhr.vercel.app" },
  { app: "crm", prefix: "CRM_", origin: process.env.CRM_ORIGIN || "https://crm-focusrealm.vercel.app" },
];
const gcloud = (args, input) =>
  execFileSync("gcloud", [...args, `--project=${PROJECT}`], { input, encoding: "utf8", stdio: ["pipe", "pipe", "inherit"] });
const readSecret = (name) => gcloud(["secrets", "versions", "access", "latest", `--secret=${name}`]);

async function main() {
  const privateKey = readSecret("SITE_IMPORT_KEY");
  const settings = {};
  const notSet = [];

  // All three must arrive before anything is saved.
  for (const { app, prefix, origin } of SOURCES) {
    const res = await fetch(`${origin}/api/cron/settings-export`, { redirect: "error", signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`${app}: the live app answered ${res.status}`);
    const sealed = await res.json();
    if (sealed.app !== app) throw new Error(`${app}: got the settings of another app`);
    const part = (name) => Buffer.from(sealed[name], "base64");
    const key = privateDecrypt({ key: privateKey, oaepHash: "sha256" }, part("key"));
    const decipher = createDecipheriv("aes-256-gcm", key, part("iv"), { authTagLength: 16 }).setAAD(Buffer.from(app)).setAuthTag(part("tag"));
    const values = JSON.parse(Buffer.concat([decipher.update(part("data")), decipher.final()]).toString("utf8"));
    let count = 0;
    for (const [name, raw] of Object.entries(values)) {
      const value = raw.trim();
      if (!value) notSet.push(prefix + name);
      else if (/[\r\n]/.test(value)) throw new Error(`${prefix}${name} has several lines, which SITE_SETTINGS can't hold`);
      else {
        settings[prefix + name] = value;
        count++;
      }
    }
    console.log(`${app}: ${count} settings received`);
  }

  // Keep what was added by hand, and never change an existing SITE_SECRET.
  for (const line of readSecret("SITE_SETTINGS").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m?.[2] && !(m[1] in settings)) settings[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  settings.SITE_SECRET ??= randomBytes(32).toString("hex");

  const block = Object.entries(settings).map(([name, value]) => `${name}="${value}"\n`).join("");
  gcloud(["secrets", "versions", "add", "SITE_SETTINGS", "--data-file=-"], block);
  console.log(`Saved ${Object.keys(settings).length} settings in SITE_SETTINGS`);
  console.log(notSet.length ? `Not set in Vercel either: ${notSet.join(", ")}` : "Nothing is missing");

  console.log("Restarting the site...");
  gcloud(["run", "services", "update", SERVICE, `--region=${REGION}`, "--update-secrets=SITE_SETTINGS=SITE_SETTINGS:latest", `--update-labels=settings=${Date.now()}`, "--quiet"]);
  console.log("Done");
}

main().catch((e) => {
  console.error(`STOPPED: ${e.message}`);
  process.exitCode = 1;
});
