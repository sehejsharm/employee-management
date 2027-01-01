/**
 * The whole Focus Realm website in one container: the Workspace at "/", the HR
 * console at "/hr", the Sales CRM at "/crm" and Mail Merge at "/mail". See
 * cloud/README.md.
 *
 * Starts the four apps on private ports, hands each one only its own
 * settings, and passes every request to the right one. No dependencies.
 */
import { spawn } from "node:child_process";
import { createHmac, timingSafeEqual } from "node:crypto";
import { readdirSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import { constants, createGzip } from "node:zlib";

const PORT = Number(process.env.PORT) || 8080;
const ROOT = process.env.SITE_ROOT || "/site";

/**
 * All settings can be pasted as one block of NAME=value lines in SITE_SETTINGS
 * (one secret to manage). A setting given on its own wins over the block.
 */
for (const line of (process.env.SITE_SETTINGS ?? "").split(/\r?\n/)) {
  const m = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
  if (!m) continue;
  const value = /^(["']).*\1$/.test(m[2]) ? m[2].slice(1, -1) : m[2];
  if (value && !process.env[m[1]]) process.env[m[1]] = value;
}
delete process.env.SITE_SETTINGS;

const SITE_SECRET = process.env.SITE_SECRET?.trim() ?? "";
const log = (...a) => console.log("[site]", ...a);

// ------------------------------------------------------------------ address

/** SITE_URL if set (a custom domain); on Cloud Run, the service's own address. */
async function findSiteUrl() {
  const explicit = process.env.SITE_URL?.trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  if (process.env.K_SERVICE) {
    const meta = async (path) => {
      const res = await fetch(`http://metadata.google.internal/computeMetadata/v1/${path}`, {
        headers: { "Metadata-Flavor": "Google" },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`metadata ${path}: ${res.status}`);
      return (await res.text()).split("/").pop();
    };
    const [number, region] = await Promise.all([meta("project/numeric-project-id"), meta("instance/region")]);
    return `https://${process.env.K_SERVICE}-${number}.${region}.run.app`;
  }
  return `http://localhost:${PORT}`;
}
const SITE_URL = await findSiteUrl();
const SITE_HOST = new URL(SITE_URL).host;

// ----------------------------------------------------------------- settings

/** Every secret the apps share with each other comes from SITE_SECRET, so there is one to set and none to match up. */
const derive = (purpose) => createHmac("sha256", SITE_SECRET).update(`focus-realm:${purpose}`).digest("hex");
const HUB_SECRET = process.env.HUB_SECRET?.trim() || derive("hub");
const CRON_SECRET = derive("jobs");
const TOKEN = derive("internal");

/** WORKSPACE_DATABASE_URL reaches the Workspace as DATABASE_URL, and nothing else does; likewise HR_, CRM_ and MAIL_. */
function ownSettings(prefix) {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) if (k.startsWith(prefix) && v?.trim()) out[k.slice(prefix.length)] = v.trim();
  return out;
}

const apps = {
  workspace: {
    label: "Workspace",
    port: 3000,
    prefix: "WORKSPACE_",
    cwd: `${ROOT}/workspace`,
    script: "server.js",
    needs: ["DATABASE_URL"],
    linked: {
      APP_URL: SITE_URL,
      HR_WEBHOOK_SECRET: derive("hr-to-workspace"),
      HR_CONSOLE_ORIGIN: "http://127.0.0.1:3001",
      CRM_ORIGIN: "http://127.0.0.1:3002",
    },
    before: (app) => migrate(app, "migrate", app.env.DATABASE_URL),
  },
  hr: {
    label: "HR console",
    port: 3001,
    prefix: "HR_",
    cwd: `${ROOT}/hr`,
    script: "server.js",
    needs: ["ONBOARDING_SECRET", "ONBOARDING_ADMIN_PASSCODE", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"],
    linked: {
      FOCUS_REALM_HUB_URL: SITE_URL,
      FOCUS_REALM_WORKSPACE_URL: SITE_URL,
      FOCUS_REALM_WORKSPACE_SECRET: derive("hr-to-workspace"),
      FOCUS_REALM_CRM_URL: `${SITE_URL}/crm`,
      FOCUS_REALM_CRM_SECRET: derive("hr-to-crm"),
    },
  },
  crm: {
    label: "Sales CRM",
    port: 3002,
    prefix: "CRM_",
    at: "/crm",
    cwd: `${ROOT}/crm`,
    script: "apps/api/dist/index.js",
    needs: ["DATABASE_URL", "R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"],
    linked: {
      APP_URL: `${SITE_URL}/crm`,
      PUBLIC_API_URL: `${SITE_URL}/crm`,
      HR_WEBHOOK_SECRET: derive("hr-to-crm"),
      ON_DEMAND_HOST: "true",
      SEED_DEMO: "false",
      DEMO_LOGINS: "false",
    },
    // Used unless the CRM_ setting is given.
    defaults: { JWT_SECRET: derive("crm-sessions"), TELEPHONY_WEBHOOK_TOKEN: derive("telephony") },
  },
  mail: {
    label: "Mail Merge",
    port: 3003,
    prefix: "MAIL_",
    at: "/mail",
    cwd: `${ROOT}/mail`,
    script: "dist/server/server/index.js",
    needs: ["DATABASE_URL", "APP_SECRET", "SUPABASE_URL", "SUPABASE_SECRET_KEY"],
    linked: {
      PUBLIC_URL: `${SITE_URL}/mail`,
      FOCUS_REALM_HUB_URL: SITE_URL,
      VITE_BASE_PATH: "/mail/",
      ON_DEMAND_HOST: "true",
      HOST: "127.0.0.1",
      // Checked by /_site/mail, which is called every ten minutes
      IMAP_POLL_INTERVAL_MS: String(9 * 60_000),
    },
    before: (app) => migrate(app, "migrate-mail", app.env.DIRECT_URL),
  },
};
for (const [name, app] of Object.entries(apps)) {
  const own = ownSettings(app.prefix);
  // Vercel's database add-ons use these names; the Workspace accepts either.
  if (app.needs.includes("DATABASE_URL")) own.DATABASE_URL ??= own.POSTGRES_URL ?? own.POSTGRES_PRISMA_URL ?? "";
  if (name === "mail") prepareMail(own);
  app.name = name;
  app.missing = app.needs.filter((k) => !own[k]).map((k) => app.prefix + k);
  app.env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    ...app.defaults,
    ...own,
    ...app.linked,
    FOCUS_REALM_HUB_SECRET: HUB_SECRET,
    CRON_SECRET,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    HOSTNAME: "127.0.0.1",
    PORT: String(app.port),
    SITE_APP: name,
    SITE_PORT: String(PORT),
    SITE_TOKEN: TOKEN,
  };
}

/**
 * The previous Mail Merge, on its own address, stays at /mail until the new one
 * has its settings. From then on the Workspace sends people to the new one.
 */
const oldMail = apps.mail.missing.length > 0 && Boolean(apps.workspace.env.MAILMERGE_ORIGIN);
if (!apps.mail.missing.length) apps.workspace.env.MAILMERGE_ORIGIN = `http://127.0.0.1:${apps.mail.port}`;

/** Mail Merge's settings come from Vercel, where each request had its own small machine. */
function prepareMail(own) {
  own.SUPABASE_SECRET_KEY ??= own.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!URL.canParse(own.DATABASE_URL)) return;
  // One connection was right there. Here one server answers everybody.
  const url = new URL(own.DATABASE_URL);
  if (!(Number(url.searchParams.get("connection_limit")) >= 5)) url.searchParams.set("connection_limit", "5");
  own.DATABASE_URL = url.toString();
  if (own.DIRECT_URL) return;
  // Migrations can't go through Supabase's shared pooler (port 6543); the same address on 5432 is for them.
  if (url.port === "6543") url.port = "5432";
  url.searchParams.delete("pgbouncer");
  own.DIRECT_URL = url.toString();
}

const ready = () => SITE_SECRET.length >= 32;

// --------------------------------------------------------------- start apps

/** Applies an app's new database migrations, if this version has any, before it serves anyone. */
async function migrate(app, folder, databaseUrl) {
  const wanted = readdirSync(`${ROOT}/${folder}/prisma/migrations`, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  const { Client } = createRequire(`${ROOT}/crm/package.json`)("pg");
  const url = new URL(databaseUrl);
  const local = ["localhost", "127.0.0.1"].includes(url.hostname) || url.searchParams.get("sslmode") === "disable";
  url.searchParams.delete("sslmode");
  url.searchParams.delete("sslrootcert");
  for (const k of ["channel_binding", "pgbouncer", "connection_limit", "schema"]) url.searchParams.delete(k);
  // Only names of already-applied migrations are read here; Prisma makes its own connection.
  const client = new Client({ connectionString: url.toString(), ssl: local ? false : { rejectUnauthorized: false }, connectionTimeoutMillis: 10_000 });
  let done = [];
  try {
    await client.connect();
    done = (await client.query(`select migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null`)).rows.map((r) => r.migration_name);
  } catch (e) {
    if (e.code !== "42P01") throw e; // no migrations table yet: a brand-new database
  } finally {
    await client.end().catch(() => {});
  }
  const todo = wanted.filter((m) => !done.includes(m));
  if (!todo.length) return;
  log(`${app.name}: applying ${todo.length} database migration(s): ${todo.join(", ")}`);
  await new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { cwd: `${ROOT}/${folder}`, env: app.env, stdio: "inherit" });
    p.on("error", reject);
    p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`migrations failed (exit ${code})`))));
  });
}

const listening = (port) =>
  new Promise((resolve) => {
    const s = net.connect(port, "127.0.0.1");
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });

/** Starts an app once and resolves when it answers. A failed start is retried by the next request. */
function start(app) {
  if (app.up) return app.up;
  // Without this, Cloud Run pauses an app that is still starting as soon as no
  // visitor is waiting, and its half-open database connection gets dropped.
  const starting = `${app.name} starting`;
  busy.add(starting);
  void stayAwake();
  app.up = (async () => {
    const t = Date.now();
    await app.before?.(app);
    const child = spawn(process.execPath, ["--require", `${ROOT}/request-context.cjs`, app.script], { cwd: app.cwd, env: app.env, stdio: "inherit" });
    app.child = child;
    let exited = false;
    child.on("error", (e) => log(`${app.name} process: ${e.message}`)); // unheard, it would stop the whole site
    child.on("exit", (code) => {
      exited = true;
      app.child = null;
      app.running = false;
      app.up = null;
      busy.delete(app.name);
      if (!stopping) log(`${app.name} stopped (exit ${code}); it starts again on the next visit`);
    });
    while (!(await listening(app.port))) {
      if (exited) throw new Error(`${app.label} stopped while starting`);
      if (Date.now() - t > 90_000) {
        child.kill();
        throw new Error(`${app.label} took too long to start`);
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    app.running = true;
    app.problem = null;
    log(`${app.name} ready in ${Date.now() - t} ms`);
    // The first app asked for gets the whole CPU; the others follow, so the next click is quick.
    for (const other of Object.values(apps)) if (!other.up && !other.missing.length) start(other).catch(() => {});
  })().catch((e) => {
    app.problem = e.message;
    app.up = null;
    log(`${app.name} could not start: ${e.message}`);
    throw e;
  }).finally(() => busy.delete(starting));
  return app.up;
}

// --------------------------------------------- keep awake for leftover work

const busy = new Set();
let holding = false;

/** While any app has unfinished work, keep one request to ourselves open: Cloud Run runs the CPU only during requests. */
async function stayAwake() {
  if (holding) return;
  holding = true;
  while (busy.size) {
    const asked = Date.now();
    await fetch(`${SITE_URL}/_site/hold`, { headers: { "x-site-token": TOKEN }, signal: AbortSignal.timeout(70_000) })
      .then((r) => r.arrayBuffer())
      .catch(() => {});
    // An instant answer came from the version being replaced during a deploy, or an error: don't hammer it.
    if (busy.size && Date.now() - asked < 1000) await new Promise((r) => setTimeout(r, 1000));
  }
  holding = false;
}

const isInternal = (req) => {
  const given = Buffer.from(String(req.headers["x-site-token"] ?? ""));
  const want = Buffer.from(TOKEN);
  return given.length === want.length && timingSafeEqual(given, want);
};

// --------------------------------------------------------------- daily jobs

/**
 * One Cloud Scheduler job calls /_site/jobs at 02:50, 04:50, 14:50, 19:50 and
 * 20:50 UTC. It needs no password: each job runs only in its own hour, once
 * per day per machine, and all of them are safe to repeat.
 */
const JOBS = [
  { hour: 2, app: "workspace", path: "/api/cron/deadlines" }, // 08:20 in India
  { hour: 4, app: "crm", path: "/api/cron/maintenance" }, // 10:20
  { hour: 14, app: "crm", path: "/api/cron/daily-reports" }, // 20:20
  { hour: 19, app: "hr", path: "/api/cron/workspace-leavers" }, // 01:20, after midnight there
  { hour: 20, app: "workspace", path: "/api/cron/backup" }, // 02:20
];
const ran = new Set();
const JOB_PAUSE_MS = 20_000;

async function runJobs(now = new Date()) {
  const results = [];
  for (const job of JOBS) {
    const key = `${now.toISOString().slice(0, 10)} ${job.path}`;
    const app = apps[job.app];
    if (job.hour !== now.getUTCHours() || ran.has(key) || app.missing.length) continue;
    ran.add(key);
    busy.add(key);
    void stayAwake();
    let ok = false;
    // A database that is waking up, or a dropped connection, shouldn't cost a day's backup: three tries, a little apart.
    for (let attempt = 1; !ok && attempt <= 3; attempt++) {
      if (attempt > 1) await new Promise((r) => setTimeout(r, JOB_PAUSE_MS));
      try {
        await start(app);
        const res = await fetch(`http://127.0.0.1:${app.port}${job.path}`, { headers: { Authorization: `Bearer ${CRON_SECRET}` }, signal: AbortSignal.timeout(600_000) });
        log(`job ${job.path}: ${res.status} ${(await res.text()).slice(0, 500)}`);
        ok = res.ok;
      } catch (e) {
        log(`job ${job.path} failed: ${e.message}`);
      }
    }
    if (!ok) ran.delete(key);
    results.push({ job: job.path, ok });
    busy.delete(key);
  }
  return results;
}

/**
 * A second Cloud Scheduler job calls /_site/mail every ten minutes. Mail Merge
 * then sends what is due and looks for replies; it knows what is left to do, so
 * an extra call does nothing.
 */
let mailCheckedAt = 0;
async function wakeMail() {
  const { mail } = apps;
  if (mail.missing.length || Date.now() - mailCheckedAt < 60_000) return true;
  mailCheckedAt = Date.now();
  try {
    await start(mail);
    const res = await fetch(`http://127.0.0.1:${mail.port}/api/internal/tick?async=true`, { headers: { Authorization: `Bearer ${CRON_SECRET}` }, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) log(`mail tick: ${res.status} ${(await res.text()).slice(0, 500)}`);
    return res.ok;
  } catch (e) {
    log(`mail tick failed: ${e.message}`);
    return false;
  }
}

// -------------------------------------------------------------------- pages

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
function page(res, status, title, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "X-Frame-Options": "DENY", ...headers });
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>:root{color-scheme:light dark}body{font:16px/1.6 system-ui,sans-serif;max-width:40rem;margin:12vh auto;padding:0 20px}h1{font-size:1.5rem;line-height:1.3}table{border-collapse:collapse;width:100%}td,th{text-align:left;vertical-align:top;padding:10px 12px 10px 0;border-bottom:1px solid #8884}code{font-size:.9em}a{color:#1a6ae0}</style>
<h1>${esc(title)}</h1>${body}</html>`);
}

async function statusPage(res) {
  // Starts whatever isn't running, so the page shows how things are now and not an old failure.
  if (ready()) {
    const starts = Object.values(apps).filter((a) => !a.running && !a.missing.length).map((a) => start(a));
    await Promise.race([Promise.allSettled(starts), new Promise((r) => setTimeout(r, 45_000))]);
  }
  const rows = Object.values(apps).map((a) => {
    const state = !ready()
      ? "Waiting for SITE_SECRET"
      : a.missing.length
        ? `${a.name === "mail" && oldMail ? "The previous version is in use. The new one is waiting for" : "Missing"}: ${a.missing.map((m) => `<code>${m}</code>`).join(", ")}`
        : a.problem
          ? "Could not start. Open the service's Logs in Google Cloud for the reason."
          : a.running
            ? "Running"
            : "Still starting; refresh in a minute";
    return `<tr><td>${a.label}</td><td>${state}</td></tr>`;
  });
  const complete = ready() && Object.values(apps).every((a) => !a.missing.length || (a.name === "mail" && oldMail));
  const title = !complete ? "Some settings are missing" : Object.values(apps).some((a) => a.problem) ? "An app could not start" : "All settings are in place";
  const secret = ready() ? "" : `<p><code>SITE_SECRET</code> ${SITE_SECRET ? "is too short: it needs at least 32 characters" : "is missing"}.</p>`;
  page(res, 200, title, `${secret}<table>${rows.join("")}</table><p>Address: ${esc(SITE_URL)}</p>`);
}

// ----------------------------------------------------------------- requests

function route(path) {
  if (path === "/crm" || path.startsWith("/crm/")) return apps.crm;
  if ((path === "/mail" || path.startsWith("/mail/")) && !oldMail) return apps.mail;
  if (path === "/hr" || ["/hr/", "/hr-static/", "/api/onboarding/", "/onboarding/"].some((p) => path.startsWith(p)) || path === "/onboarding") return apps.hr;
  return apps.workspace;
}

const HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);
const strip = (headers) => Object.fromEntries(Object.entries(headers).filter(([k]) => !HOP.has(k)));
const PRIVATE_ADDRESS = new RegExp(`^https?://(localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0):(${Object.values(apps).map((a) => a.port).join("|")})(?=/|$)`);
const COMPRESSIBLE = /^(text\/|application\/(json|javascript|manifest\+json)|image\/svg)/;

function forward(app, path, req, res) {
  const headers = strip(req.headers);
  // Google appends the visitor's real address last; anything before it was typed by the visitor.
  const ip = String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "").split(",").pop().trim();
  headers["x-forwarded-for"] = headers["x-real-ip"] = ip;
  headers["x-forwarded-proto"] = new URL(SITE_URL).protocol.slice(0, -1);
  headers["x-forwarded-host"] = req.headers.host ?? SITE_HOST;
  delete headers["x-site-token"];
  delete headers["x-focusrealm-hub"]; // only we may say a request came through the website
  if (app === apps.hr) headers["x-focusrealm-hub"] = HUB_SECRET;

  const upstream = http.request({ host: "127.0.0.1", port: app.port, method: req.method, path, headers }, (from) => {
    const out = strip(from.headers);
    // Next.js builds some redirects from its own private address; keep visitors on this website.
    if (out.location) out.location = out.location.replace(PRIVATE_ADDRESS, "") || "/";
    if (app.at && path.startsWith("/assets/") && from.statusCode === 200) out["cache-control"] = "public, max-age=31536000, immutable";
    const zip =
      app.at && req.method !== "HEAD" && from.statusCode === 200 && !out["content-encoding"] &&
      COMPRESSIBLE.test(out["content-type"] ?? "") && /\bgzip\b/.test(req.headers["accept-encoding"] ?? "");
    if (zip) {
      delete out["content-length"];
      delete out["accept-ranges"];
      if (out.etag && !out.etag.startsWith("W/")) out.etag = `W/${out.etag}`;
      out["content-encoding"] = "gzip";
      out.vary = out.vary ? `${out.vary}, Accept-Encoding` : "Accept-Encoding";
    }
    res.writeHead(from.statusCode, out);
    from.on("error", () => res.destroy());
    if (zip) from.pipe(createGzip({ flush: constants.Z_SYNC_FLUSH })).pipe(res);
    else from.pipe(res);
  });
  upstream.on("error", (e) => {
    if (res.headersSent || res.destroyed) return res.destroy();
    log(`${app.name} ${req.method} ${path.split("?")[0]}: ${e.message}`);
    sorry(app, res);
  });
  res.on("close", () => upstream.destroy());
  req.pipe(upstream);
}

const sorry = (app, res) =>
  page(res, 503, `${app.at === "/mail" ? "" : "The "}${app.label} isn't available right now`, `<p>Wait a few seconds, then <a href="">try again</a>. If it keeps happening, tell a founder.</p>`, { "Retry-After": "5" });

async function handle(req, res) {
  const [path] = req.url.split("?");

  if (path.startsWith("/_site/")) {
    if (path === "/_site/status") return statusPage(res);
    if (path === "/_site/jobs" && ready()) {
      const results = await runJobs();
      res.writeHead(results.every((r) => r.ok) ? 200 : 500, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ results }));
    }
    if (path === "/_site/mail" && ready()) return res.writeHead((await wakeMail()) ? 204 : 500).end();
    if (ready() && isInternal(req)) {
      if (path === "/_site/busy") {
        const q = new URL(req.url, "http://x").searchParams;
        if (q.get("state") === "on") {
          busy.add(q.get("app"));
          void stayAwake();
        } else busy.delete(q.get("app"));
        return res.writeHead(204).end();
      }
      if (path === "/_site/hold") {
        const until = Date.now() + 55_000;
        while (busy.size && Date.now() < until && !res.destroyed) await new Promise((r) => setTimeout(r, 250));
        return res.writeHead(204).end();
      }
    }
    return res.writeHead(404).end();
  }
  if (!ready()) return statusPage(res);

  // Cloud Run gives a service two addresses; sign-ins and links belong to one.
  const host = req.headers.host ?? SITE_HOST;
  if (process.env.K_SERVICE && host !== SITE_HOST && host.endsWith(".run.app") && SITE_HOST.endsWith(".run.app") && ["GET", "HEAD"].includes(req.method)) {
    return res.writeHead(308, { Location: SITE_URL + req.url }).end();
  }

  const app = route(path);
  if (app.missing.length) return page(res, 503, `${app.at === "/mail" ? "" : "The "}${app.label} isn't set up yet`, `<p>A founder can see what's missing on the <a href="/_site/status">setup page</a>.</p>`);
  if (!app.running) {
    try {
      await start(app);
    } catch {
      return sorry(app, res);
    }
  }
  forward(app, app.at ? req.url.slice(app.at.length).replace(/^(?!\/)/, "/") : req.url, req, res);
}

let stopping = false;
const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    log("request failed:", e);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});
server.requestTimeout = 0;
server.keepAliveTimeout = 620_000; // longer than Google's front end keeps connections
server.listen(PORT, () => {
  log(`listening on ${PORT} for ${SITE_URL}`);
  if (!ready()) return log("SITE_SECRET is missing or shorter than 32 characters; see /_site/status");
  if (!apps.workspace.missing.length) start(apps.workspace).catch(() => {});
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    stopping = true;
    server.close();
    for (const app of Object.values(apps)) app.child?.kill("SIGTERM");
    setTimeout(() => process.exit(0), 8000).unref();
    const check = setInterval(() => Object.values(apps).every((a) => !a.child) && (clearInterval(check), process.exit(0)), 100);
  });
}
