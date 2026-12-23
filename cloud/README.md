# The whole website in one free container

The Workspace (`/`), HR console (`/hr`) and Sales CRM (`/crm`) run together as
**one Google Cloud Run service with one address**. People sign in once, to the
Workspace, and move between the three from there. Each app keeps its own
repository and its own database.

To set it up, paste [SWITCH_PROMPT.md](SWITCH_PROMPT.md) into Claude in Chrome.
Everything is done in the browser.

## How it works

```
visitor ─► server.mjs ─┬─ /hr, /hr-static, /api/onboarding ─► HR console
                       ├─ /crm ─────────────────────────────► Sales CRM
                       └─ everything else ──────────────────► Workspace
```

- `Dockerfile` fetches the latest code of all three repositories and builds them.
- `server.mjs` starts the apps, gives each one only its own settings, and applies new Workspace database migrations.
- `request-context.cjs` keeps the machine awake while an app finishes work after a page has loaded (Cloud Run pauses it otherwise).

## Settings

Put them all in one secret called `SITE_SETTINGS`, one `NAME=value` per line:

| Name | What it is |
|---|---|
| `SITE_SECRET` | Any random text of 32 or more characters. The secrets the apps use with each other are made from it. Changing it signs people out of the CRM. |
| `WORKSPACE_…` | Every setting of the old Workspace project, with `WORKSPACE_` in front: `DATABASE_URL` becomes `WORKSPACE_DATABASE_URL` |
| `HR_…` | The same for the HR console |
| `CRM_…` | The same for the Sales CRM |

Optional: `SITE_URL` (your own domain, e.g. `https://app.example.com`) and
`HUB_SECRET` (only if Mail Merge is served at `/mail`: the same value as its
`FOCUS_REALM_HUB_SECRET`, plus `WORKSPACE_MAILMERGE_ORIGIN`).

**Leave these out**; they are filled in automatically: `APP_URL`,
`PUBLIC_API_URL`, `CRON_SECRET`, `HR_WEBHOOK_SECRET`, `JWT_SECRET`,
`HR_CONSOLE_ORIGIN`, `CRM_ORIGIN`, and everything starting with `FOCUS_REALM_`.

**`HR_ONBOARDING_SECRET` must be the original value.** It unlocks passwords
already saved in the HR console; a new value makes them unreadable.

Open `/_site/status` to see which settings are missing. It shows names, never values.

## Day to day

- **Workspace changes** go live by themselves when they reach the live branch.
- **HR or CRM changes** deploy the same way once `cloud/auto-deploy.mjs` has been run in Cloud Shell; it adds a trigger for each. To rebuild by hand: Google Cloud → Cloud Build → Triggers → **Run**.
- **Undo a bad update:** Cloud Run → the service → Revisions → pick the previous one → Manage traffic → 100%.
- **Daily jobs:** one Cloud Scheduler job calls `/_site/jobs` with the schedule `50 2,4,14,19,20 * * *` (UTC). The list is in `server.mjs`.
- The first visit after a quiet spell takes a few seconds while the machine wakes.

The repositories must stay public for the build to fetch them. If you make them
private, the build needs a GitHub token first.
