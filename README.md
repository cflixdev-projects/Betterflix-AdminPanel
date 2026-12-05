# BetterFlix Admin

Private admin panel for BetterFlix.

- **Live:** https://betterflix-admin.netlify.app
- **Hosting:** Netlify site `betterflix-admin` (functions + Netlify Blobs)
- **Source:** this repo

The page is public but locked: the admin code is checked server-side
(`ADMIN_CODE` environment variable on Netlify) and never reaches the browser.
The session is a signed HttpOnly / Secure / SameSite=Strict cookie.

Features:

- Build registry with **Veraltet** / **Gesperrt** overrides per version
- Live sessions: platform, version, account or guest, IP, last seen
- One row per account, with every device it is signed in on
- Targeted messages (everyone / guests / one install) and delivery receipts
- Auto-refresh every 5 s

Run locally: `netlify dev` (needs the `ADMIN_CODE` / `ADMIN_SECRET` env vars).
