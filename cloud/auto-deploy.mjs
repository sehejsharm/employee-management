/**
 * Run once in Google Cloud Shell: makes changes to the HR console and the Sales
 * CRM go live by themselves, as Workspace changes already do.
 *
 * It copies the Workspace's build trigger, focus-realm-deploy, once for each of
 * the other two repositories. Every build fetches the latest code of all three
 * apps, so the copies only differ in which repository starts them. The original
 * trigger isn't changed, and running this again skips what already exists.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const PROJECT = "focus-realm-518514";
const ORIGINAL = "focus-realm-deploy";
const WORKSPACE = { repo: "employee-management", branch: "claude/friendly-heisenberg-mgxoro" };
const COPIES = [
  { name: "focus-realm-deploy-hr", repo: "focusrealmhr", branch: "main" },
  { name: "focus-realm-deploy-crm", repo: "crm-focusrealm", branch: "claude/zealous-darwin-565r0v" },
];

const gcloud = (...args) =>
  execFileSync("gcloud", ["builds", "triggers", ...args, "--region=global", `--project=${PROJECT}`], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

/** The other repositories have no Dockerfile for the site, so their builds fetch the Workspace's first. */
const FETCH_DOCKERFILE = {
  id: "fetch-site-dockerfile",
  name: "gcr.io/cloud-builders/git",
  entrypoint: "bash",
  args: ["-c", `git clone -q --depth 1 --branch ${WORKSPACE.branch} https://github.com/sehejsharm/${WORKSPACE.repo} /tmp/site && cp -r /tmp/site/cloud ./cloud`],
};

function main() {
  const all = JSON.parse(gcloud("list", "--format=json"));
  const original = all.find((t) => t.name === ORIGINAL);
  if (!original) throw new Error(`There is no trigger called ${ORIGINAL} in the global region. Found: ${all.map((t) => t.name).join(", ") || "none"}`);
  if (original.github?.name !== WORKSPACE.repo || !original.github.push?.branch || !original.build?.steps?.length) {
    throw new Error(`${ORIGINAL} isn't set up the way this script expects. It has: ${Object.keys(original).join(", ")}`);
  }
  const folder = mkdtempSync(path.join(tmpdir(), "triggers-"));
  for (const { name, repo, branch } of COPIES) {
    if (all.some((t) => t.name === name)) {
      console.log(`${name}: already there`);
      continue;
    }
    // Images keep the same name whichever repository started the build.
    const copy = JSON.parse(JSON.stringify(original).replace(/\$(REPO_NAME\b|\{REPO_NAME\})/g, WORKSPACE.repo));
    for (const key of ["id", "createTime", "resourceName", "includedFiles", "ignoredFiles"]) delete copy[key];
    copy.name = name;
    copy.description = `Rebuilds the Focus Realm site when ${repo} changes`;
    copy.github = { ...copy.github, name: repo, push: { branch: `^${branch}$` } };
    copy.build.steps = [FETCH_DOCKERFILE, ...copy.build.steps];
    const file = path.join(folder, `${name}.json`);
    writeFileSync(file, JSON.stringify(copy, null, 2));
    gcloud("import", `--source=${file}`);
    console.log(`${name}: created`);
  }
  console.log(`Build machine: ${original.build.options?.machineType ?? "default"}`);
  console.log("Done. HR and CRM changes now go live by themselves.");
}

try {
  main();
} catch (e) {
  console.error(`STOPPED: ${e.message.split("\n")[0]}`);
  process.exitCode = 1;
}
