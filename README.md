# LWH Load Photos

Read-only photo viewer for **ArcBest / CFMOTO** — search and download the dock photos (seal, trailer open, product, damage, paperwork) taken in the **Dock Appointments** app.
Static PWA on GitHub Pages → `arc.photos.logisticswarehouse.net` · data in Supabase (LWH Companion project).

## How it fits together

| Piece | Where | What it does |
|---|---|---|
| PWA (`index.html`, `assets/`) | GitHub Pages | Sign in, search loads, view/download photos, print/PDF packet |
| `load-photos` Edge Function | LWH Companion | All sign-in checks; returns customer-safe load fields + short-lived (2 h) photo links |
| `lp_*` tables + functions | LWH Companion | Customer logins, sessions, activity log. Locked to the Edge Function (no public access) |
| Photos | `appt_photos` + private bucket `dock-photos` | Written only by the Dock Appointments app. Nothing here can change or delete a photo |

Customers never see driver phone numbers, carrier contact info or team notes.

## Who signs in
- **Customers (ArcBest, CFMOTO):** email + password. Each person gets their own login (Customer logins tab). They pick their own password on first sign-in. 6 wrong tries = 15-minute lockout.
- **LWH team:** "LWH team" tab with the same **name + PIN** as the dock app. Dock **admins** also see **Customer logins** (add / reset password / turn off) and everyone on the team sees **Activity** (who searched, opened, downloaded or printed what).

## What customers can do
- Search by PO/BOL, conf #, trailer #, seal #, carrier/SCAC or shipment model; date range (today → 13 months); inbound/outbound; **damage only**
- Open a load: details (carrier, trailer, seal, door, check-in/done times, shipment lines) and photos grouped by type; full-screen viewer with swipe
- **Download all (zip)** for one load (photos named by type + a `_load-info.txt`), or a zip of up to 50 loads from the search results (one folder per load)
- **Print / save PDF** photo record, **Copy link** to a load (the link still requires sign-in)

## Retention
Full photos stay in Supabase **13 months** (`appt_settings.photo_archive_days` = 395), then the dock app's Drive archive moves them to Google Drive (kept 36 months). Archived photos show as "Archived — ask LWH".

## One-time setup
1. GitHub repo **Settings → Pages**: deploy from `main` / root. Custom domain `arc.photos.logisticswarehouse.net` (CNAME file is in the repo).
2. DNS for logisticswarehouse.net: `CNAME arc.photos → nbr1hawgfan.github.io`.
3. Sign in on the **LWH team** tab → **Customer logins** → add each ArcBest / CFMOTO person → send them the message it gives you.

## Another customer later
Naming pattern: `<customer>.photos.logisticswarehouse.net`. For a second customer, copy this repo, change the CNAME/branding, and give that customer's loads their own tag so each customer only ever sees their own photos (the ArcBest site would then filter to ArcBest loads). Add the new site's address to `ALLOWED` in the Edge Function.
