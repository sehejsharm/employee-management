/**
 * Loaded into each app (node --require). Google Cloud Run pauses the CPU as
 * soon as the last response is sent, which would freeze work the apps leave
 * for afterwards: phone notifications, call analysis, daily reports. Next.js
 * and @vercel/functions both look for a `waitUntil` here; ours tells the front
 * server (server.mjs) to keep the machine awake until that work is finished.
 */
const http = require("node:http");

let pending = 0;
function report(state) {
  const req = http.request({
    host: "127.0.0.1",
    port: Number(process.env.SITE_PORT),
    method: "POST",
    path: `/_site/busy?app=${process.env.SITE_APP}&state=${state}`,
    headers: { "x-site-token": process.env.SITE_TOKEN },
  });
  req.on("error", () => {});
  req.on("response", (res) => res.resume());
  req.end();
}

const context = {
  waitUntil(promise) {
    if (pending++ === 0) report("on");
    Promise.resolve(promise)
      .catch(() => {})
      .finally(() => {
        if (--pending === 0) report("off");
      });
  },
};
for (const name of ["@next/request-context", "@vercel/request-context"]) {
  globalThis[Symbol.for(name)] = { get: () => context };
}
