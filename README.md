# VT-Room: deploying on Render

Live classes with video, slides, whiteboard, attendance, scheduling, co-hosts and a Pro plan. This folder is ready to deploy as a single Render web service. It has no npm dependencies (Node 20 or newer is all it needs).

## What changed in this version

The interface has a new look: a redesigned dashboard, a floating bottom toolbar in the live room, and a five-step "Create a class" wizard (class and host, access, start and duration, materials, review). Light and dark mode follow the device setting. The whole app now uses one deep-green (#14594b) and gold (#f2b632) theme with a light/dark switch (top-right button; it remembers the choice and otherwise follows the device). The live room bottom bar is one full-width row: Mute, Camera, Hand, Chat, More and Leave. People sits in the top panel, and Present, Share screen and Whiteboard are inside More. The live room toolbar keeps its original look but is slimmer, and now holds Present, Share screen, Whiteboard and Annotation. Signing in, creating an account or leaving a class opens the dashboard. Only `public/index.html` changed. Deploy exactly as before; no new settings are needed.

## What is in this folder

| Path | What it is |
|---|---|
| `server.mjs` | The web server: serves the app and runs the API. Also closes expired free classes once an hour. |
| `public/` | The app itself (`index.html`, logos, icons). |
| `functions/` | The API: live classes (`lk`), settings (`config`), payments (`billing`), Paystack messages (`paystack-webhook`), hourly clean-up (`enforce`). |
| `lib/` | Shared code for the API. |
| `supabase.sql` | The one table the app needs in Supabase. |
| `render.yaml` | Render Blueprint (creates the service and asks you for the keys). |
| `Dockerfile` | Only if you pick the Docker runtime instead of Node. |
| `.env.example` | Every setting, for running on your own computer. |

## Before you start: three accounts

1. **LiveKit** (live video): create a project at livekit.io. From Settings, Keys, copy the **WebSocket URL** (`wss://...livekit.cloud`), an **API key** and its **secret**.
2. **Supabase** (host accounts): create a project. From Project settings, API, copy the **Project URL**, the **anon public key** and the **service_role key**. Keep the service_role key secret.
3. **Paystack** (Pro plan, optional until you want to charge): from Settings, API keys, copy the **secret key**. Under Products, Plans, create a **monthly** plan and copy its **plan code** (starts with `PLN_`). Use test keys with a test plan, live keys with a live plan. Never mix them.

## Deploy, step by step

Render deploys from a Git repository, so the folder goes to GitHub first.

1. **Put this folder in a new GitHub repository** (private is fine):
   ```
   git init
   git add .
   git commit -m "VT-Room"
   git branch -M main
   git remote add origin https://github.com/YOUR-NAME/vt-room.git
   git push -u origin main
   ```
2. In Render: **New, Blueprint**, connect the repository, and apply. Render reads `render.yaml` and asks for each key listed below. (Prefer clicking through? Use **New, Web Service** instead, with Runtime **Node**, Build command `npm install --omit=dev`, Start command `node server.mjs`, Health check path `/healthz`, then add the same environment variables.)
3. Wait for the first deploy to finish. Your address is shown at the top of the service, like `https://vt-room.onrender.com`. Use it in the next steps.

### Settings (environment variables)

| Name | Required | What to put |
|---|---|---|
| `LIVEKIT_URL` | yes | `wss://your-project.livekit.cloud` |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | yes | from LiveKit |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | yes | from Supabase |
| `PAYSTACK_SECRET_KEY` | for Pro | from Paystack |
| `PAYSTACK_PLAN_CODE` | for Pro | the `PLN_...` code. The numeric plan ID also works. |
| `PAYSTACK_PRICE_NGN` | optional | monthly price in naira, for example `5000`. Used to create the plan if the code is missing or wrong. |
| `PRO_PRICE_LABEL` | optional | text on the upgrade button, for example `N5,000 / month`. Read from Paystack when empty. |
| `FREE_MINUTES` | optional | longest class a free host can run. Default `40`. |
| `AUTH_PROVIDERS` | optional | social buttons such as `google`. Leave empty for email sign-in only. |
| `SITE_URL` | only with your own domain | `https://classes.yourdomain.com`. On Render the service address is detected automatically. |

## After the first deploy

**Supabase**
1. SQL Editor: paste and run `supabase.sql`. Run it again whenever you receive an updated copy; it is safe to run more than once. (The latest copy adds the dashboard's profile photo, default settings and saved classes.)
2. Authentication, Providers: make sure **Email** is on.
3. Authentication, URL Configuration: set **Site URL** to your Render address, and add `https://YOUR-SERVICE.onrender.com/**` under **Redirect URLs**. If you skip this, confirmation emails point to `localhost` and show "This site can't be reached". (If someone already clicked such a link, their email is confirmed anyway. They can open your real site and sign in.)

**Paystack** (for Pro)
1. Settings, API Keys & Webhooks: set the **Webhook URL** to `https://YOUR-SERVICE.onrender.com/api/paystack-webhook`. Use the test webhook field for test keys and the live one for live keys.
2. Paystack sends renewals, failed payments and cancellations to that address, which keeps each account's Pro dates right.

**Your own domain (optional)**: Render, Settings, Custom Domains. Then set `SITE_URL` to the new address and update the Supabase and Paystack addresses above.

## Check that it works

1. Open your address. The home page loads. `/healthz` says `ok`.
2. Press **Create a class**. You should be asked to create a host account with your email.
3. Create the account (confirm the email if Supabase asks), then create a class. Start now, 40 minutes. You land in the class, in Speaker view.
4. Open the class link in a private window and join as a learner. The host admits you.
5. Choose a class longer than 40 minutes. A message offers **Upgrade to Pro**.
6. Upgrade with a Paystack test card. You return to your account screen showing **Pro plan** within a few seconds.

## Pro plan: what happens

- After paying, Paystack sends the person back to the app. The app confirms the payment straight away and unlocks Pro. If the person closes the page before returning, it is confirmed the next time they sign in.
- If a payment cannot be confirmed, the account screen says why, shows the payment reference, and has a **Check again** button.
- A **payment reminder** appears on the home page only from 5 days before the Pro payment is due, down to the day itself. After a missed payment, a 3-day grace period keeps Pro on and the reminder asks the host to update their card. Hosts who cancelled see **Renew Pro** instead.

## Dashboard (profile page)
- Every signed-in account has a **Dashboard** (the account button on the home page). It has three tabs.
- **Profile**: the account name with the email underneath, a profile photo (upload, change or remove; resized to a small square so it loads fast), editable name, the plan, and sign out.
- **Meetings**: *Meeting settings* (defaults for who can join and class length, used whenever a new class is created) and *My classes*, which lists **ongoing**, **scheduled** and **past** classes with their links. **Return to class** rejoins an ongoing class as host (or co-host) if the person left early. **Start class** opens a scheduled class from 15 minutes before its start. **Copy link**, **Add to calendar** and **Share** are there for scheduled ones. Co-hosts see classes they can return to, labelled Co-host.
- **About**: about VT-Room and Extreme-Go Tech.
- **One-time database update:** run the latest `supabase.sql` in the Supabase SQL editor (it is safe to run more than once). It adds the profile photo and defaults to `profiles`, and a `classes` table that remembers each class. Until it is run, nothing breaks: ongoing classes still show (they come from the live service), scheduled classes and the photo are kept on the device, and the dashboard says an update is pending.

## Hosts and classes (summary)

- Hosts sign in with their email. A class belongs to that email, so the host can rejoin from any device using the class link.
- A new class opens in **Speaker view**. **Present** (top bar) offers upload, screen share or whiteboard. Nothing is presented until the host chooses to.
- Hosts can **start now** or **schedule** (date, start time, length). Free hosts: up to 40 minutes. Longer needs Pro. A scheduled class is opened from its link, from 15 minutes before the start, and people who arrive early wait and are let in automatically. Share the **link**, not just the code.
- The owner can add **co-hosts** and **pass host control** by email (More, Co-hosts and host control).
- Cameras are portrait on phones and tablets, landscape on computers, with autofocus where the browser allows it.

## Render notes

- **Free instances sleep** after about 15 minutes without visitors, and the first visit afterwards takes up to a minute. That is fine for testing but not for a live class, so use a paid instance type for real teaching. The hourly clean-up of expired free classes only runs while the service is awake.
- **Logs** are under Logs in the Render service. Errors from LiveKit, Supabase or Paystack show up there.
- **Redeploys** happen automatically when you push to the repository. A deploy does not drop learners already in a class: the live video runs through LiveKit, not through this server. They only cannot sign in or start a class during the few seconds of the restart.
- One service is enough for many classes at once, because video goes through LiveKit.

## Run it on your own computer

```
cp .env.example .env      # fill it in
node --env-file=.env server.mjs
```
Then open http://localhost:10000. Use Node 20.6 or newer.

## If something goes wrong

| You see | Cause and fix |
|---|---|
| "Host sign-in is not set up yet" | The three `SUPABASE_*` settings are missing on Render. Add them and let the service redeploy. |
| "provider is not enabled" | A social sign-in button is listed in `AUTH_PROVIDERS` but not enabled in Supabase. Empty `AUTH_PROVIDERS` for email only. |
| Confirmation email opens "localhost refused to connect" | Supabase Site URL is still `localhost`. Set it to your Render address (see above). The account is already confirmed. |
| "Plan ID/code specified is invalid" | The plan code is from the other Paystack mode, or is not a plan code. Set `PAYSTACK_PLAN_CODE` from the same mode as the secret key, or set `PAYSTACK_PRICE_NGN` and the plan is created for you. |
| Paid, but still on the Free plan | Open the account screen and press **Check again**. If it still fails, check the Paystack webhook URL, and read the Render logs. |
| "We could not find an open class with this code" | Wrong code, class ended, or a scheduled class opened without its link. Use the class link. |
| "This site can't be reached" on your Render address | The service is still deploying or asleep. Wait a minute and refresh. |

## Note taker (Pro)
Hosts on a Pro class get a Notes button. It transcribes speech in the browser (Web Speech API; Chrome, Edge, Safari) with speaker names and times. Participants see a Notes on pill with an opt-out. Notes can be copied or downloaded as .txt, and download from the panel.
Saved notes: the transcript is saved to the host's account when they leave (or press Save to dashboard) and appears under Account > Meetings > Class notes, where the host can download or delete it. Run the updated supabase.sql once to create the class_notes table.

Installable app (PWA): the site has a manifest and service worker, and shows an Install banner when opened. Needs HTTPS (Render provides it).

## Plans, recording and attendance
- Yearly plan: set PAYSTACK_PLAN_CODE_ANNUAL (a Paystack plan with interval annually) or PAYSTACK_PRICE_NGN_ANNUAL. With it set, upgrading shows a Monthly / Yearly chooser. Without it, only the monthly plan is offered.
- Recordings are now 1080p (10 Mbps video, 192 kbps audio). Files are larger than before.
- Attendance shows each participant's email (the address they typed when joining, sent privately to the host) and can be downloaded as CSV.

## Dashboard and class creation design
The app now opens on the dashboard (lime and deep green design, light and dark). Home shows the profile card with the Completed / Upcoming / Live Now pie, Insights, plan card and Manage Class/Meeting; Classes shows the pie with every class and its date; Settings opens the account page. Class creation uses the same card design (workflow unchanged).

## Theme
App-wide theme is cream and deep green with lime accents. The class room has the reference bottom bar (Leave in orange) and a cream side panel; layout and feature positions are unchanged.

## Latest tweaks
- Join page (desktop): form on the left, camera preview on the right, aligned.
- Meeting room follows the light/dark theme; all active/selected toolbar states use one lime colour (Leave stays orange).
- Insights card: class count removed, card shortened.

- Logo: new VT community logo (in-app, installed app icon, PWA, apple-touch). Browser tab icon: connected-people mark in a dark-to-light green gradient. Animated loader (spinning ring, pulsing logo, floating mark) shows on startup.

- Home screen redesigned as a landing page (pill nav, hero, device mockup with floating cards, features). Classes view keeps the sidebar.
