/**
 * Hands Mail Merge's settings from its author to this website. They travel as
 * one line of text that only the website's own Google Cloud project can read.
 *
 *   The author, in the Fr-Mailer folder:   node settings.mjs seal [file, normally .env]
 *   The owner, in Google Cloud Shell:      node settings.mjs add <that line>
 *
 * Only names are printed, never values.
 */
import { execFileSync } from "node:child_process";
import { createCipheriv, createDecipheriv, createPublicKey, privateDecrypt, publicEncrypt, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const PROJECT = "focus-realm-518514";
const SITE = process.env.SITE_ORIGIN || "https://focus-realm-962169664208.asia-southeast1.run.app";
// Its private half is the secret SITE_IMPORT_KEY in that Google Cloud project.
const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAtmRLjGmvm+fJbcO5drV0
nBpIqqGYRDicg4MOUpel0ekR9o6r1xtMgfuI+kX/VxfKzUbt6LoEJZ0KqpdWO8G5
c3fN8VS0huAundt3acJDClvBA8HE7JrxhKkkkMUd9jM5QrYKp6BqQ+1KJz+ws6Ku
0yQu95kWX8d06poGcKvTt5GIPHUN9ihdHfEwVxH6JHGvQL5OMFCG+mdBMnoZQX7e
v57KzLSg+48ISMOT2TozRAONG4L6Xx8zbzpboey3G0IBOag9Tsqt2bx7NrN4ZOs3
Hqimuyl5eV/1wvY8mcbEbTNsvfXNkC8YT8I0u8Wn1Ww/poprXf0ScAXnRr3j5N9k
mGd2jbrwmgbgOf7UKFG2URSNxE6UDmw73ZFKq8fN3n36OZhCbytUWISJYO4xkWQo
0g7kCbWOro6+14vs4FyR4YbKJGZ1NdJ6CeExZa7szPKm5UhRs3Zlek1ab4y7ktoP
zVafPJyuXi560phzK/GxzAme4XE3YGOVnKH9HYGq9p1ZE+N4bBbTR8qKrWvDEEsf
Fi8vl/r+h9t0weHiXb9oyqSvHSgcdGeDIwD4BlkLALPKUwPZ9LmXwvMfugVFri4A
xjyMfeLO4sKExPnplyglwojwbs9lS1m6a5ietQryGn8/wg+lYpd9RcuBe4zh53Hi
tnwIs9J0OsavIV65jCkA7Z0CAwEAAQ==
-----END PUBLIC KEY-----`;
const NEEDED = ["DATABASE_URL", "APP_SECRET", "SUPABASE_URL"];
const KEYS = ["SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"]; // either one
const OTHERS = [
  "DIRECT_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_STORAGE_BUCKET",
  "SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASS", "SMTP_FROM_EMAIL", "SMTP_FROM_NAME",
  "IMAP_HOST", "IMAP_PORT", "IMAP_USER", "IMAP_PASS", "IMAP_POLL_ENABLED",
  "ALLOW_LIVE_SENDING", "ALLOWED_TEST_RECIPIENTS", "DAILY_SEND_LIMIT", "MAILBOX_MAX_SEND_RATE_PER_MINUTE", "GEMINI_API_KEY", "GEMINI_MODEL",
];
const NAMES = [...NEEDED, ...KEYS, ...OTHERS];
const AAD = Buffer.from("mail");

function seal(file = ".env") {
  const all = { ...process.env, ...(existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {}) };
  const values = Object.fromEntries(NAMES.map((name) => [name, all[name]?.trim()]).filter(([, value]) => value));
  const missing = [...NEEDED.filter((name) => !values[name]), ...(KEYS.some((name) => values[name]) ? [] : [KEYS[0]])];
  if (missing.length) throw new Error(`${missing.join(", ")} not found in ${file}. It needs the settings of the live app.`);
  const { hostname } = new URL(values.DATABASE_URL);
  if (["localhost", "127.0.0.1", "[::1]", "db", "postgres"].includes(hostname)) throw new Error("DATABASE_URL is a database on this computer. Use the settings of the live app.");
  const lines = Object.keys(values).filter((name) => /[\r\n"]/.test(values[name]));
  if (lines.length) throw new Error(`${lines.join(", ")} has several lines or a quote in it, which the website can't store`);

  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(AAD);
  const data = Buffer.concat([cipher.update(JSON.stringify(values), "utf8"), cipher.final()]);
  const sealedKey = publicEncrypt({ key: createPublicKey(PUBLIC_KEY), oaepHash: "sha256" }, key);
  console.log(`Included: ${Object.keys(values).join(", ")}\n\nSend this line back. Only Focus Realm's website can read it:\n`);
  console.log(`MAIL1.${[sealedKey, iv, cipher.getAuthTag(), data].map((part) => part.toString("base64url")).join(".")}`);
}

const gcloud = (args, input) => execFileSync("gcloud", [...args, `--project=${PROJECT}`], { input, encoding: "utf8", stdio: ["pipe", "pipe", "inherit"] });
const readSecret = (name) => gcloud(["secrets", "versions", "access", "latest", `--secret=${name}`]);

async function add(line = "") {
  const [version, ...parts] = line.trim().split(".");
  if (version !== "MAIL1" || parts.length !== 4) throw new Error("that isn't the whole line. It starts with MAIL1.");
  const [sealedKey, iv, tag, data] = parts.map((part) => Buffer.from(part, "base64url"));
  const privateKey = readSecret("SITE_IMPORT_KEY");
  let values;
  try {
    const key = privateDecrypt({ key: privateKey, oaepHash: "sha256" }, sealedKey);
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 }).setAAD(AAD).setAuthTag(tag);
    values = JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8"));
  } catch {
    throw new Error("the line is incomplete or was changed on the way. Copy it again. Nothing was saved");
  }
  const names = Object.keys(values).filter((name) => NAMES.includes(name) && !/[\r\n"]/.test(values[name]));

  const kept = readSecret("SITE_SETTINGS").split(/\r?\n/).filter((l) => l.trim() && !/^\s*MAIL_/.test(l));
  if (!kept.some((l) => /^\s*SITE_SECRET\s*=/.test(l))) throw new Error("SITE_SETTINGS doesn't look right; nothing was changed");
  gcloud(["secrets", "versions", "add", "SITE_SETTINGS", "--data-file=-"], [...kept, ...names.map((name) => `MAIL_${name}="${values[name]}"`), ""].join("\n"));
  console.log(`Saved ${names.length} settings next to the ${kept.length} already there: ${names.join(", ")}`);

  console.log("Restarting the site...");
  // Four apps need more room. The free allowance covers the same number of hours either way.
  gcloud(["run", "services", "update", "focus-realm", "--region=asia-southeast1", "--memory=2Gi", "--update-secrets=SITE_SETTINGS=SITE_SETTINGS:latest", `--update-labels=settings=${Date.now()}`, "--quiet"]);

  const job = "focus-realm-mail";
  if (!gcloud(["scheduler", "jobs", "list", "--location=asia-south1", "--format=value(name)"]).split(/\s+/).some((name) => name.split("/").pop() === job)) {
    gcloud(["scheduler", "jobs", "create", "http", job, "--location=asia-south1", "--schedule=*/10 * * * *", "--time-zone=Etc/UTC", `--uri=${SITE}/_site/mail`, "--http-method=GET", "--attempt-deadline=180s", "--max-retry-attempts=0"]);
    console.log("Added the ten-minute check that sends what is due and looks for replies");
  }

  for (let i = 0; i < 24; i++) {
    const mode = await fetch(`${SITE}/mail/api/auth/mode`, { signal: AbortSignal.timeout(60_000) }).then((r) => r.json()).catch(() => null);
    if (mode?.data?.hubUrl === SITE && !("hub" in mode.data)) return console.log("Done. The new Mail Merge is live.");
    await new Promise((r) => setTimeout(r, 5_000));
  }
  throw new Error(`the settings are saved, but the new Mail Merge isn't answering yet. See ${SITE}/_site/status`);
}

const [command, value] = process.argv.slice(2);
try {
  if (command === "seal") seal(value);
  else if (command === "add") await add(value);
  else throw new Error("use: node settings.mjs seal, or: node settings.mjs add <line>");
} catch (e) {
  console.error(`STOPPED: ${e.message.split("\n")[0]}`);
  process.exitCode = 1;
}
