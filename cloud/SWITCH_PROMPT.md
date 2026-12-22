# Moving Focus Realm to Google Cloud Run

Paste everything in the box into Claude in Chrome. Be signed in to Vercel,
Google, GitHub, Supabase and Cloudflare in the same browser first. You'll be
asked to step in for four things: billing, approving access to GitHub, pasting
secret values, and signing in to test.

````
Move my three Focus Realm apps from Vercel to ONE Google Cloud Run service. They are already packaged to run together in the GitHub repository sehejsharm/employee-management (cloud/Dockerfile): the Workspace at /, the HR console at /hr, the Sales CRM at /crm. Work in the browser only. Vercel must stay live and unchanged until I say otherwise.

RULES
- Never read out, copy, screenshot, summarise or type a secret value (passwords, keys, database addresses). I paste those myself. Names of settings are fine.
- If a page shows secret values, tell me and wait until I say it is closed.
- Do not enter payment details, accept terms or approve GitHub access for me. Stop and ask me to do it.
- Do not reset, rotate or delete any existing key or database password. The live apps still use them.
- Do not delete or change anything in Vercel, except where part 7 says so.
- If a screen differs from these steps, choose the closest match and tell me. If a choice could cost money, stop and ask.

PART 1: GOOGLE CLOUD PROJECT
1. Open console.cloud.google.com. Create a project named "focus-realm". If I have no billing account, stop so I can add one; Cloud Run needs a card even for free use.
2. Billing → Budgets & alerts → create a budget for this project: 1 USD a month (or the nearest amount in my currency), alerts at 50%, 90% and 100%. Tell me that this warns me but does not stop charges.
3. Enable these APIs if asked: Cloud Run, Cloud Build, Artifact Registry, Secret Manager, Cloud Scheduler.

PART 2: LIST THE SETTINGS (names only)
4. In Vercel, open Settings → Environment Variables for each of these projects, and write down the NAMES that apply to Production, and which are marked Sensitive:
   - employee-management → prefix WORKSPACE_
   - focusrealmhr → prefix HR_
   - crm-focusrealm → prefix CRM_
   Also check for shared team variables linked to them.
5. Drop these names; they are filled in automatically: APP_URL, PUBLIC_API_URL, CRON_SECRET, HR_WEBHOOK_SECRET, JWT_SECRET, HR_CONSOLE_ORIGIN, CRM_ORIGIN, DEMO_LOGINS, SEED_DEMO, everything starting with FOCUS_REALM_, everything starting with VERCEL, and everything starting with NEXT_PUBLIC_.
6. Show me a list with one line per remaining name, the prefix in front, and nothing after the equals sign. Example: DATABASE_URL in employee-management becomes WORKSPACE_DATABASE_URL=
   Put SITE_SECRET= as the first line.
7. For each name marked Sensitive, tell me where I can find the value again:
   - R2_…: Cloudflare → R2 → Manage API tokens. The old secret can't be shown, so I create an ADDITIONAL token for the same bucket and keep the old one.
   - SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY: Supabase → the project → Settings → API keys.
   - DATABASE_URL or POSTGRES_URL: Supabase → Connect, or Neon → Connection details. Supabase does not show the database password. If I don't have it, STOP and tell me: resetting it breaks the live site until Vercel is updated too.
   - GOOGLE_CLIENT_SECRET: Google Cloud → the project that owns the sign-in → APIs & Services → Credentials.
   - ONBOARDING_SECRET (HR), and GOOGLE_TOKEN_KEY (Workspace) if it exists: must be the ORIGINAL values. New ones make saved data unreadable. If I don't have one, STOP and tell me. Do not suggest making a new one.

PART 3: ONE SECRET WITH ALL THE SETTINGS
8. In Google Cloud → Security → Secret Manager → Create secret. Name: SITE_SETTINGS. In the "Secret value" box, type the list from step 6 with the values left empty. Do NOT press Create.
9. STOP and tell me: "Fill in the values, then press Create secret, then tell me 'saved'." Also tell me:
   - SITE_SECRET is a new random text of 40 or more letters and numbers from my password manager, which I should save there.
   - Values go directly after the equals sign, one per line.
   - Lines I leave empty are ignored.
   Don't look at the page until I say "saved".

PART 4: CREATE THE SERVICE
10. Cloud Run → Create service → "Continuously deploy from a repository" → Set up with Cloud Build → GitHub. If it asks to connect GitHub or install the Google Cloud Build app, stop so I can approve it, for the repository sehejsharm/employee-management only.
11. Repository: sehejsharm/employee-management. Branch: ^claude/friendly-heisenberg-mgxoro$ . Build type: Dockerfile. Source location: /cloud/Dockerfile
12. Settings:
   - Service name: focus-realm
   - Region: asia-south1 (Mumbai)
   - Authentication: Allow public access (the apps have their own sign-in)
   - Billing: Request-based
   - Scaling: Auto. Minimum instances 0, MAXIMUM INSTANCES 1. If there are both service and revision limits, set both.
   - Ingress: All
   - Container port 8080, memory 1 GiB, CPU 1, startup CPU boost ON
   - Request timeout 600 seconds, maximum concurrent requests per instance 250
   - Execution environment: default
   - Variables & Secrets → Secrets exposed as environment variables → name SITE_SETTINGS, secret SITE_SETTINGS, version "latest". If it says the service account needs access to the secret, press Grant.
   - Cloud SQL, VPC, GPU, volumes: none
   Read these back to me, then press Create.
13. Wait for the build, about 5 to 15 minutes. If it fails, open the build log and tell me the last error lines. If it stopped on a time limit, open Cloud Build → Triggers → the trigger → set the timeout to 1800 seconds, and run it again.
14. Artifact Registry → the repository it created → Edit → Cleanup policies: add "Keep most recent versions" with count 2, and a delete policy for any tag state older than 1 day. Turn off dry run. Check that vulnerability scanning is off, because it costs money.

PART 5: CHECK IT
15. The address must look like https://focus-realm-NUMBER.asia-south1.run.app. If Cloud Run shows two addresses, use that one. Open ADDRESS/_site/status
   - "All settings are in place": continue.
   - Something missing: tell me the names. I add them in Secret Manager → SITE_SETTINGS → New version, pasting the whole list again. Then Cloud Run → Edit & deploy new revision → Deploy.
   - "Could not start": Cloud Run → Logs. Tell me the lines starting with [site], without any secret values.

PART 6: CONNECT THE OTHER SERVICES TO THE NEW ADDRESS (add, never remove)
16. Google sign-in: only if WORKSPACE_GOOGLE_CLIENT_ID is in the list. Google Cloud → the project that owns that client → Credentials → the OAuth client → Authorized redirect URIs → ADD: ADDRESS/api/google/callback
17. Cloudflare → R2 → the CRM's recordings bucket → Settings → CORS policy → ADD the new address to AllowedOrigins, without a slash at the end. Keep the existing entries.
18. If the CRM uses Exotel or Twilio, tell me. Don't change it.

PART 7: TEST, THEN SWITCH THE DAILY JOBS
19. Open ADDRESS and stop so I can sign in to the Workspace. Then check these, and note pass or fail with the final address of each:
   a. The Workspace home page opens and shows my real data.
   b. The switcher opens the HR console without asking for a passcode, and shows the real people list.
   c. The switcher opens the Sales CRM without a second sign-in, and shows real data.
   d. In the HR console, a person's record opens. Don't change anything and don't press "reveal".
   e. Reloading a page inside /crm and inside /hr keeps working.
   f. The browser's address always starts with ADDRESS.
20. Tell me the results and STOP. Go on only if everything passed and I say "switch".
21. After I say "switch": in Vercel, for employee-management, focusrealmhr and crm-focusrealm, open Settings → Cron Jobs → Disable. Change nothing else. This stops the daily jobs from running twice.
22. Google Cloud → Cloud Scheduler → Create job: name focus-realm-daily, region asia-south1, frequency 50 2,4,14,19,20 * * * , time zone UTC, target HTTP, URL ADDRESS/_site/jobs, method GET, auth header none, retries 0, attempt deadline 10 minutes.
23. Press "Force run" once and check that the result is Success. It normally does nothing outside its set hours.

REPORT
- the new address
- each test's result
- the settings you used in step 12
- settings that are still missing (names only)
- anything you couldn't do
Do not delete the Vercel projects or change the Vercel plan. That comes later.
````

## Afterwards

1. Use the new address for a few days while the old one stays available. Both use the same databases, so nothing gets out of step.
2. Tell the team the new address. Anyone who installed the app on their phone should install it again and turn notifications on again.
3. Send any open onboarding or offboarding links again from the new HR console.
4. Then remove the three Focus Realm projects from Vercel.
