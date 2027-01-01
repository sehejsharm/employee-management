# Mail Merge

The code is in [Lopezzz56/Fr-Mailer](https://github.com/Lopezzz56/Fr-Mailer). The website uses:

- `version`: the commit in use
- `fetch.sh`: gets that commit and adds the patch
- `workspace-sign-in.patch`: what lets people sign in with their Workspace ID, the founders' Mail audit page, and what Google Cloud needs. It is skipped once that repository contains it.

## Updates

Every half hour, `.github/workflows/mail-merge-updates.yml` looks for new commits on that repository's
`main`. It adds the patch, builds the app and tests sign-in, sending and the mail audit. If all of that works, it
updates `version`, which deploys the website. If not, the website keeps the version it has and GitHub
emails whoever last changed the schedule.

To check right away: GitHub → Actions → **Mail Merge updates** → **Run workflow**.

If an update changes the same lines as the patch, make the patch again:

```sh
git clone https://github.com/Lopezzz56/Fr-Mailer && cd Fr-Mailer
git apply --3way ../employee-management/cloud/mail/workspace-sign-in.patch   # then fix the conflicts
git add -A && git diff --cached --binary --full-index > ../employee-management/cloud/mail/workspace-sign-in.patch
git rev-parse HEAD > ../employee-management/cloud/mail/version
```

## Settings

They start with `MAIL_` in `SITE_SETTINGS`. Until they are there, `/mail` keeps opening the previous Mail Merge.
`settings.mjs` hands them over without anyone in between being able to read them:

1. Mail Merge's author, in the Fr-Mailer folder, with the live app's settings in `.env`:
   ```sh
   node -e "fetch('https://raw.githubusercontent.com/sehejsharm/employee-management/HEAD/cloud/mail/settings.mjs').then(r=>r.text()).then(t=>{const f=require('os').tmpdir()+'/settings.mjs';require('fs').writeFileSync(f,t);require('child_process').spawnSync('node',[f,'seal'],{stdio:'inherit'})})"
   ```
   It prints one encrypted line to send back. If it says a setting is not found, or that the database is on this computer, put the live value in `.env` and run it again. `npx vercel env pull .env.live --environment=production` gets them from Vercel, except those marked Sensitive.
2. The owner, in Google Cloud Shell: `node settings.mjs add <the line it printed>`. This also gives the site 2 GB of memory and adds the Cloud Scheduler job `focus-realm-mail`, which calls `/_site/mail` every ten minutes. It replaces the outside service that used to wake Mail Merge on Vercel; switch that one off.

**`APP_SECRET` must be the original value.** It unlocks the saved mailbox passwords and the unsubscribe links in emails already sent.

On first start the site adds one column and one table to the database for signing in, and one table for the mail audit, filled with the emails sent so far. It changes nothing that is there, and the author's own copy keeps working on the same database: the two take turns, so nothing is sent twice.

## Moving the database to Focus Realm

Supabase can hand over the whole project. Data, files, addresses and keys stay the same, so nothing is copied and no setting changes ([what changes](https://supabase.com/docs/guides/platform/project-transfer/what-changes)). Between two free accounts there is no downtime.

1. **Back up first:** `pg_dump "$DIRECT_URL" -Fc -f mail.dump`, and keep the file safe.
2. In Focus Realm's Supabase account, make a **new, separate organization** for Mail Merge on the free plan and invite the author as **Developer**. Don't use the organization with the HR database: its members can see that too.
3. The author opens the project → Settings → General → **Transfer project** and picks that organization. The author must be Owner of the current one. A free account can own two running projects.
4. Remove the author from the new organization, unless they should keep access.
5. Change the database password and the secret API key, since the author knows them, then update `MAIL_DATABASE_URL`, `MAIL_DIRECT_URL` and `MAIL_SUPABASE_SECRET_KEY`. This stops the author's own copy, so do it when it is no longer needed. Keep `APP_SECRET`.
6. In Supabase → SQL Editor, run `lock-down.sql`.

Emails already sent link to the author's address for unsubscribing. Keep that address working, or redirect `/u/*` from it to `/mail/u/*` here.
