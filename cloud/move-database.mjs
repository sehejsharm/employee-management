/**
 * TEMPORARY: run once in Google Cloud Shell to copy the Workspace database out
 * of Vercel into a new, empty Neon database, then delete this file.
 *
 *   1. Asks for the new database's connection string (hidden while pasted).
 *   2. Makes the old database read-only, so nothing written during the copy is lost.
 *   3. Copies it, then compares every table row for row.
 *   4. Points the site at the new database and checks that it answers.
 *
 * If any step fails, the old database is made writable again and stays in use.
 * The old data is never changed or deleted. Only table names and counts are printed.
 */
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline";

const PROJECT = "focus-realm-518514";
const REGION = "asia-southeast1";
const SERVICE = "focus-realm";
const SITE = process.env.SITE_ORIGIN || "https://focus-realm-962169664208.asia-southeast1.run.app";
const IMAGE = process.env.PG_IMAGE || "postgres"; // official image, from Docker Hub
const NAMES = ["WORKSPACE_DATABASE_URL", "WORKSPACE_DATABASE_URL_UNPOOLED"];

const gcloud = (args, input) =>
  execFileSync("gcloud", [...args, `--project=${PROJECT}`], { input, encoding: "utf8", stdio: ["pipe", "pipe", "inherit"] });

let major = 17;
/** Runs a shell line with Postgres' own tools. Connection strings travel in the environment, never on the command line. */
function pg(line, env) {
  const names = Object.keys(env);
  try {
    return execFileSync("docker", ["run", "--rm", "-i", "--network=host", ...names.flatMap((n) => ["-e", n]), `${IMAGE}:${major}-alpine`, "bash", "-c", `set -eo pipefail; ${line}`], {
      env: { ...process.env, ...env },
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (e) {
    const said = String(e.stderr || e.message).replace(/postgres(ql)?:\/\/\S+/g, "(connection string)");
    throw new Error(said.trim().split("\n").slice(-4).join("\n"));
  }
}
const sql = (url, query) => pg(`psql "$URL" -XAtq -v ON_ERROR_STOP=1 -c "$QUERY"`, { URL: url, QUERY: query });

function ask(question, hidden) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) console.log("");
      resolve(answer.trim());
    });
    if (hidden) rl._writeToOutput = () => {};
  });
}

/** Neon's pooled address has "-pooler" after the endpoint name; the direct one doesn't. */
function addresses(text) {
  let url;
  try {
    url = new URL(text.replace(/^psql\s+/, "").replace(/^(['"])(.*)\1$/, "$2"));
  } catch {
    throw new Error("That isn't a connection string. It should start with postgresql://");
  }
  if (!/^postgres(ql)?:$/.test(url.protocol) || !url.password || url.password.includes("*")) {
    throw new Error("The connection string has no password in it. In Neon, click Show password, then copy it again");
  }
  const [first, ...rest] = url.hostname.split(".");
  const endpoint = first.replace(/-pooler$/, "");
  const at = (name) => {
    const copy = new URL(url);
    copy.hostname = [name, ...rest].join(".");
    return copy.toString();
  };
  if (!url.hostname.endsWith(".neon.tech")) {
    if (process.env.PG_IMAGE) return { endpoint: url.host + url.pathname, direct: url.toString(), pooled: url.toString() }; // rehearsals only
    throw new Error("That isn't a Neon connection string");
  }
  return { endpoint, direct: at(endpoint), pooled: at(`${endpoint}-pooler`) };
}

const TABLES = `select quote_ident(tablename) from pg_tables where schemaname = 'public' order by 1`;
/** Name, row count and a fingerprint of every row, whatever order they are stored in. */
function fingerprint(url) {
  const tables = sql(url, TABLES).split("\n").filter(Boolean);
  if (!tables.length) return "";
  const each = tables.map(
    (t) => `select '${t.replace(/'/g, "''")}' as t, count(*) as n, coalesce(md5(string_agg(h, '' order by h)), '-') as h from (select md5(r::text) as h from public.${t} r) x`,
  );
  return sql(url, `set timezone = 'UTC'; select t || ' ' || n || ' ' || h from (${each.join(" union all ")}) y order by t`);
}
/** Counters such as task numbers, which must carry on from where they were. */
const COUNTERS = `select sequencename || ' ' || coalesce(last_value::text, '-') from pg_sequences where schemaname = 'public' order by 1`;

async function main() {
  const block = gcloud(["secrets", "versions", "access", "latest", "--secret=SITE_SETTINGS"]);
  const setting = (name) => block.match(new RegExp(`^${name}="(.*)"$`, "m"))?.[1];
  const from = addresses(setting(NAMES[1]) || setting(NAMES[0]) || "");

  const to = addresses(await ask("Paste the NEW database's connection string, then press Enter (it stays hidden): ", true));
  if (to.endpoint === from.endpoint) throw new Error("That is the database the site already uses. Paste the new one's");

  const version = (url) => Math.floor(Number(sql(url, "show server_version_num")) / 10_000);
  console.log("Checking both databases...");
  const [oldMajor, newMajor] = [version(from.direct), version(to.direct)];
  if (newMajor < oldMajor) throw new Error(`The new database is Postgres ${newMajor}, older than the current ${oldMajor}. Create it with Postgres ${oldMajor}`);
  if (sql(to.direct, TABLES)) throw new Error("The new database already has tables. Use an empty one");
  major = oldMajor;

  console.log("Ready. The Workspace will be read-only for a few minutes, and the old Vercel Workspace stays read-only afterwards.");
  if ((await ask("Type MOVE to start: ")) !== "MOVE") throw new Error("Nothing was changed");

  const name = `"${sql(from.direct, "select current_database()").replace(/"/g, '""')}"`;
  let switched = false;
  try {
    sql(from.direct, `alter database ${name} set default_transaction_read_only = on`);
    sql(from.direct, "select count(pg_terminate_backend(pid)) from pg_stat_activity where datname = current_database() and usename = current_user and pid <> pg_backend_pid()");

    console.log("Copying...");
    pg(`pg_dump -Fc --no-owner --no-acl -n public "$OLD" | pg_restore --no-owner --no-acl -n public --single-transaction --exit-on-error -d "$NEW"`, { OLD: from.direct, NEW: to.direct });

    console.log("Comparing every row...");
    const [before, after] = [fingerprint(from.direct), fingerprint(to.direct)];
    if (!before || before !== after || sql(from.direct, COUNTERS) !== sql(to.direct, COUNTERS)) throw new Error("The copy doesn't match the original");
    const rows = before.split("\n").map((l) => l.split(" "));
    console.log(`Every row matches: ${rows.reduce((sum, r) => sum + Number(r.at(-2)), 0)} rows in ${rows.length} tables`);

    let next = block.replace(new RegExp(`^(${NAMES.join("|")})=.*\\n?`, "gm"), "");
    if (!next.endsWith("\n")) next += "\n";
    next += `${NAMES[0]}="${to.pooled}"\n${NAMES[1]}="${to.direct}"\n`;
    gcloud(["secrets", "versions", "add", "SITE_SETTINGS", "--data-file=-"], next);
    switched = true;
    console.log("Restarting the site on the new database...");
    restart();
    await healthy();
  } catch (e) {
    console.log("Putting everything back...");
    if (switched) gcloud(["secrets", "versions", "add", "SITE_SETTINGS", "--data-file=-"], block);
    sql(from.direct, `begin read write; alter database ${name} reset default_transaction_read_only; commit`);
    sql(from.direct, "select count(pg_terminate_backend(pid)) from pg_stat_activity where datname = current_database() and usename = current_user and pid <> pg_backend_pid()");
    if (switched) restart();
    throw new Error(`${e.message}\nThe site is back on the old database, and nothing was lost`);
  }
  console.log("Done. The Workspace now uses the new database. The old one is untouched and read-only: keep it as a backup.");
}

function restart() {
  gcloud(["run", "services", "update", SERVICE, `--region=${REGION}`, "--update-secrets=SITE_SETTINGS=SITE_SETTINGS:latest", `--update-labels=settings=${Date.now()}`, "--quiet"]);
}

async function healthy() {
  let last = "";
  for (let i = 0; i < 24; i++) {
    try {
      const res = await fetch(`${SITE}/api/health`, { signal: AbortSignal.timeout(20_000) });
      if (res.ok) return;
      last = String(res.status);
    } catch (e) {
      last = e.message;
    }
    await new Promise((r) => setTimeout(r, 5_000));
  }
  throw new Error(`The site didn't start on the new database (${last})`);
}

main().catch((e) => {
  console.error(`STOPPED: ${e.message}`);
  process.exitCode = 1;
});
