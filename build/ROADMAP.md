# APWA Northern Nevada Branch — Engineering Roadmap & Execution Plan

> Technical execution spec for upgrading the four `APWANN-Chair` repositories (`northern-cards`, `apwa-nn-jobs-board`, `ListSender`, `listsender-site`) and deploying six new branch automations on a ~$11–12/yr zero-ops stack.
>
> **Core invariants:**
> 1. **Human-in-the-loop sending:** No email blasts members, the venue, or Nevada Chapter contacts automatically; drafts or preview-and-confirm screens are always required.
> 2. **Google Sheets remains the human-readable record:** Every automated flow mirrors state into Sheets so non-technical future Chairs can inspect or override data.
> 3. **Zero broken QR codes:** Existing `https://apwann-chair.github.io/northern-cards/*` URLs stay live permanently (mirrored alongside the new branch domain rather than redirected) so QR scans, Service Worker `redirect: 'manual'`, `#hash` URLs, and Apps Script `UrlFetchApp` keep working.
> 4. **Chapter-owned accounts only:** Cloudflare, AWS SES, GitHub (`APWANN-Chair`), Square, and Google (`APWANN.Chair@gmail.com`) all belong to the chapter.

---

## System Architecture (Target State)

| Layer | Technology | Cost | Role |
| --- | --- | --- | --- |
| Domain & DNS | Cloudflare Registrar (`.org`, e.g. `apwann.org`) | ~$10.11/yr | Clean QR links, SPF/DKIM/DMARC email auth, same-origin routing |
| Static Public Pages & Board UI | Cloudflare Pages (`apwann.org`) + mirrored GitHub Pages | $0 | Business cards, `/register`, `/join`, `/sponsor`, `/feedback`, `/pdh`, `/speak`, same-origin `/board/*` (`apwann.org/jobs` proxied or `jobs.apwann.org`) |
| Board Auth | Cloudflare Access (Zero Trust, ≤50 users) | $0 | Path-gated `/board/*` & `/api/board/*` (bypassing `sw.js` & manifest); synced from `officers.yml` + `APWANN.Chair@gmail.com` |
| API & Webhooks | Cloudflare Worker (`apwann.org/api/*`) + KV/D1 + Durable Object/Queue | $0 | Square/SNS webhooks, Sheets Service Account proxy (serialized writes), Turnstile verify, R2 uploads, SESv2 `SendBulkEmail`, DST-aware crons |
| Blob Storage | Cloudflare R2 (≤10 GB) | $0 | Client-resized `<200 KB` PNG sponsor logos (sole store), generated social promo PNGs, PDH PDF cache (keyed by `drive_file_id`) |
| Bulk & Transactional Email | Amazon SESv2 (`news@apwann.org`, Reply-To `APWANN.Chair@gmail.com`) | ~$1/yr | `SendBulkEmail` (50/call), PDH magic links, SNS-verified bounce/complaint webhooks, RFC 8058 POST-only unsubscribe (no open/click tracking) |
| Google Sheets & Apps Script | Google Sheets + Apps Script (`@google/clasp`) | $0 | Authoritative records (`APWA Members`, `Luncheon Registration` + `Headcount`, `Sponsors List`, `Speakers`, `FY Summary`), PDH PDFs, `APWANN.Chair@gmail.com` Gmail Draft endpoint |
| Scheduled Builds | GitHub Actions | $0 | Daily jobs board scrape, hash-gated Puppeteer card/tent/social renders (R2 PNGs), `clasp` deploys |

---

## Phase 1: Foundation Fixes Across Existing Repos (Local / CI Only)

### 1A. `apwa-nn-jobs-board` *(Completed)*
- **Filter precision (`jobs.py`):**
  - Match `INCLUDE` only against `title + category` (not `department`), reserving `department` for `DOMAIN` when paired with `LEAD`.
  - Add `human resources|admin services|management analyst|business license|community engagement` to `TITLE_EXCLUDE`.
  - Add `TMWRF`, `TMWA`, `RTC`, `TRFMA`, `SWPPP`, `SCADA`, `EIT`, `PLS` to `KEEP_UPPER`.
- **Duplicate requisition collapsing (`jobs.py`):**
  - Keep `docs/jobs.json` flat (written for `newsletter.gs`, since retired; the board's newsletter reads the same list).
  - In `render()`, group entries sharing `(agency, tidy(title), format_salary(salary)[0])` into one table row showing an `N openings` badge, unique locations, earliest close / newest post date for sorting, and compact per-requisition links.
- **Partial-failure carryover (`jobs.py` + `refresh.yml`):**
  - Implement `merge_incomplete(fresh_jobs, previous_jobs, incomplete_agencies)` (expanding `"State of Nevada"` to all `STATE_DIVISIONS`).
  - When some sources fail but others succeed, carry over prior `docs/jobs.json` entries for failed agencies, write `partial_failure.md`, commit the fresh healthy updates, and open/comment on a GitHub warning issue. Only abort without writing when zero postings are fetched.
- **Schedule & manual intake:**
  - Switch `.github/workflows/refresh.yml` to daily (`0 15 * * *`, 7 AM PST / 8 AM PDT).
  - Add `.github/ISSUE_TEMPLATE/submit-job.yml` for non-technical manual submissions (RTC Washoe, TRFMA, TRI-GID, City of Fallon).
- **Acceptance test:** `python -m unittest discover -s tests -v` passes with new tests covering NDOT admin drops, `TMWRF`, duplicate grouping, and partial-failure carryover.

### 1B. `northern-cards` CI Optimization *(Completed)*
- **Hash-gated Chrome install (`build/needs-chrome.mjs` + `.github/workflows/build-cards.yml`):**
  - Run `build.mjs` and `sponsors.mjs` first, then run pure-Node `needs-chrome.mjs` checking `render.hash`/`tents.hash` and missing outputs.
  - Cache `~/.cache/puppeteer` via `actions/cache@v4` keyed on `build/package-lock.json`.
  - Gate `actions/cache` + `npx puppeteer browsers install chrome` on `steps.chrome_check.outputs.needed == 'true'`, and gate `render.mjs` and `tents.mjs` per-target on `steps.chrome_check.outputs.cards == 'true'` and `steps.chrome_check.outputs.tents == 'true'` respectively.
- **Acceptance test:** `cd build && node --test` passes including `tests/needs-chrome.test.mjs`; dry-run shows `needed=false` when outputs match hashes.

### 1C. `ListSender` & `listsender-site` *(Completed)*
- Update `listsender-site/index.html` to mention read-only Google Sheets loading alongside Gmail sign-in (preserving `google-site-verification` meta tag and `DiazoDigital@gmail.com`).
- Add `ListSender/.github/workflows/release.yml` triggered on `v*` tags (`windows-latest`, injects `GoogleClientBundle.cs` from secret `GOOGLE_CLIENT_BUNDLE_CS`, builds Release, runs `dotnet test tests/ListSender.Tests`, zips `List Sender.exe` + `.config` + `How to install.md`, creates GitHub Release).
- **Acceptance test:** `dotnet test tests\ListSender.Tests` passes all 253+ tests.

---

## Phase 2: Branch Domain, `clasp` Deployments & Cloudflare Backbone

### 2A. Branch Domain & DNS
- Register `.org` domain (`apwann.org`) under `APWANN.Chair@gmail.com` Cloudflare account.
- Host `apwann.org` on **Cloudflare Pages** (keeping `/`, `/board/*`, `/api/*`, `/register`, `/join`, `/sponsor`, `/feedback`, `/pdh`, `/speak` on the same origin so `board.html`'s `../assets/*` relative paths work without cross-origin CORS/JWT preflight issues).
- Keep `apwann-chair.github.io/northern-cards/*` **mirrored** rather than redirected (preserving Service Worker `redirect: 'manual'`, `#hash` URLs, and Apps Script `UrlFetchApp`).
- Route `/jobs` via Worker/Pages proxy to `apwa-nn-jobs-board` (or bind `jobs.apwann.org`, since GitHub Pages allows only one custom domain).
- Whitelist `apwann.org` (alongside `apwann-chair.github.io`) in Cloudflare Turnstile widget hostnames (`officers.yml`), and configure Amazon SES SPF/DKIM/DMARC DNS records.

### 2B. Automated Apps Script Deployment (`clasp`)
- Restructure Apps Script sources into three `clasp` project folders inside `northern-cards/gas/`:
  - `gas/checkin/` (`checkin.gs` kept **unsplit** — avoiding `build/tests/checkin.test.mjs` breakage and throwaway churn right before Phase 2C moves those routes to the Worker — plus `appsscript.json`, `.clasp.json`, and a lightweight Web App handler running as `APWANN.Chair@gmail.com` for Phase 3B/5 Gmail draft creation)
  - `gas/certificates/` (`certificates.gs`, `appsscript.json`, `.clasp.json` with Gmail API service enabled in manifest)
  - `gas/newsletter/` (`newsletter.gs`, `appsscript.json`, `.clasp.json` — retired after the Phase 4 cutover: its menu only points to `/board/#email`)
- Store Sheet IDs (`MEMBERS_SHEET_ID`, `SPONSORS_SHEET_ID`, `CHECKIN_SHEET_ID`, `SPEAKERS_SHEET_ID`) in Script Properties while **retaining fallback Sheet IDs** in code so offline `node --test` and initial cutover continue working.
- Publish the `.clasprc.json` GCP OAuth consent screen to **Production** mode (preventing 7-day Testing token expiration).
- Add `.github/workflows/deploy-gas.yml` (path-filtered on `gas/**`, runs `node --test`): runs `clasp push` + `clasp deploy -i <deploymentId>` **only** for standalone Web Apps (`gas/checkin`), and `clasp push` only for container-bound scripts (`gas/certificates`, `gas/newsletter`, which execute `HEAD` inside their bound Sheets).
- **Acceptance test:** Editing a comment in `gas/checkin/` and pushing updates the live Apps Script deployment without changing the `/exec` URL; `node --test` passes offline.

### 2C. Cloudflare Worker + Cloudflare Access + Square Webhooks
- New directory `worker/` (`wrangler.toml`, zero heavy frameworks, plain TypeScript/ESM + `vitest` tests) routed on same-origin `apwann.org/api/*`:
  - **Auth middleware & Access path-gating:** Cloudflare Access gates `/board/*` and `/api/board/*` by path while explicitly **bypassing** `sw.js` and `manifest.webmanifest`. Worker validates `Cf-Access-Jwt-Assertion` against Cloudflare Access JWKS for all `/api/board/*` routes (rejects unauthenticated requests with `401`). `sync-access-policy.mjs` syncs `officers.yml` emails automatically, always includes `APWANN.Chair@gmail.com`, and honors an optional `access_email` per officer (fallback when corporate `.gov` filters block OTP emails).
  - **Google Sheets Service Account client:** Uses WebCrypto RS256 JWT signing (zero Node polyfills) to obtain short-lived OAuth tokens for reading/writing chapter Sheets (shared with the chapter Service Account email as Editor).
  - **Square Webhook receiver (`POST /api/webhooks/square`):**
    - Verifies `x-square-hmacsha256-signature` using `SQUARE_WEBHOOK_SIGNATURE_KEY`.
    - Deduplicates Square `event_id`s (KV/D1) and rejects stale/out-of-order updates (`version` / `updated_at` check).
    - Responds `<10s` and executes follow-up Square Orders/Customers/Sheets API fetches inside `ctx.waitUntil()`.
    - Admits only **paid orders / confirmed tenders** (`state === 'COMPLETED'` or confirmed tenders, or explicit `$0` comps — never pulling `OPEN` unpaid carts) and **excludes sponsorship invoice orders** from attendee/ticket counts and ticket P&L.
    - Handles `order.created`, `order.updated`, `refund.updated` → serializes Google Sheets writes (`Luncheon Registration > Attendees`) via a **Cloudflare Durable Object or Queue** (Worker mutex) + refreshes KV roster; a **periodic reconciliation cron** heals any missed or partial writes.
    - Handles `invoice.payment_made` / `payment.updated` → triggers Sponsor auto-`Paid` update matched on immutable `Sponsor ID` / `Invoice ID` (Phase 5C).
    - Document expanded `SQUARE_TOKEN` scopes (`INVOICES_WRITE`, `CUSTOMERS_WRITE`, `PAYOUTS_READ` alongside Orders/Payments read) in `HANDOFF.md`.
  - **Board Check-in API (`GET/POST /api/board/attendees`, `POST /api/board/checkin`):**
    - Replaces public `attendees.enc.json` and shared `ATTENDEES_PASSPHRASE`.
    - Offline PWA check-in preserved safely: `sw.template.js` caches ONLY responses where `res.ok && !res.redirected` AND `content-type` includes `application/json` (preventing a `302 → 200` Access login page from overwriting cached JSON); offline check-in mutations are queued in **IndexedDB** so they survive `401` Access session re-auth; tapping **Lock** wipes cached attendee PII from CacheStorage/IndexedDB and hits `/cdn-cgi/access/logout`.
  - **Public Form Endpoints (`POST /api/public/join`, `/leave`, `/sponsor`, `/feedback`, `/pdh`, `/speak`):**
    - Enforces honeypot + minimum fill time + Cloudflare Turnstile verification (`apwann.org` whitelisted) + KV rate-limiting per IP/email.
- **Acceptance test:**
  - `apwann.org/board/` blocks anonymous access, grants access via officer email OTP (or `access_email`), and `Lock` wipes PII + logs out.
  - Square webhook `vitest` suite covers **retried events, out-of-order arrivals, `OPEN` cart filtering, invoice-order exclusion, and partial-failure reconciliation**; sandbox order webhook updates KV + Google Sheet within 5 seconds.
  - Check-in works in airplane mode, retains queued mutations in IndexedDB across `401` re-auth, and syncs when back online.

---

## Phase 3: Deployment #1 (Luncheon Runbook & Monday 3 PM Treasurer Headcount) & Deployment #5 (Nevada Chapter Social Cards)

### 3A. Deployment #1 — Luncheon Runbook & Monday 3 PM COB Venue Headcount
**Operational rules:**
- Luncheons are held on **Thursdays** at the **same fixed venue & caterer**.
- Final headcount is due **Monday COB (5:00 PM PT)** before the Thursday event.
- Headcount must be **editable** (for speakers, sponsor comps, freebies, board guests, walk-in buffer, and comp dietary needs).
- The final email is **sent by the Treasurer** (identified by `role: "Branch Treasurer"` in `officers.yml`).

**Data model (`Headcount` tab in `Luncheon Registration` as single authoritative write store; KV as short-TTL read cache):**
```json
{
  "eventId": "ETOXZ2QXSDJ4REM7QDIOETGO",
  "eventName": "APWA Northern Nevada January 2027 Luncheon",
  "eventDate": "2027-01-21",
  "headcountDueAt": "2027-01-19T17:00:00-08:00",
  "revision": 4,
  "paidSeats": 48,
  "adjustments": [
    { "id": "speakers", "label": "Speakers (auto from Speakers tab)", "count": 2, "dietary": "1 Vegetarian" },
    { "id": "sponsors", "label": "Sponsor comps", "count": 2, "dietary": "" },
    { "id": "freebies", "label": "Freebies / Board / Guests", "count": 1, "dietary": "" },
    { "id": "buffer", "label": "Walk-in buffer", "count": 3, "dietary": "" }
  ],
  "notes": "Standard podium, wireless lav mic, projector screen.",
  "sentAt": null,
  "sentBy": null
}
```
- **Single write authority & comp dedup:** All UI edits write to Google Sheets (`Headcount` tab) first and invalidate/refresh the short-TTL KV cache (avoiding Sheet/KV dual-write split-brain); scheduled email generators perform an explicit revision check against the Sheet before sending. Auto-populated speaker and sponsor comp emails are cross-checked against paid Square orders so buyers aren't double-counted.
- **Holiday deadline overrides:** Support per-event `headcountDueAt` in `events.json` / `Headcount` when a T-3 Monday is a federal holiday (e.g., **MLK Day `2027-01-18`** before the `2027-01-21` luncheon shifts due date/nudges to Tuesday `2027-01-19`).

**Scheduled Worker Cron triggers (paired PST/PDT UTC crons gated in code by `America/Los_Angeles` + KV idempotency flags per `(eventId, nudgeType)`):**
1. **T-14 days (Thursday 2 weeks prior, 9:00 AM PT):** Audits Square `event-details.json` for missing `Topic:`, `Speaker:`, or `PDH:` lines and checks `Sponsors List` for an unconfirmed sponsor; emails Chair if anything is missing.
2. **T-3 days (or `headcountDueAt` date) — 3:00 PM PT (2 hours before 5:00 PM COB deadline):**
   - Pulls live paid Square count (excluding `OPEN` carts and sponsorship invoice orders) + dietary list + authoritative `Headcount` Sheet adjustments.
   - Emails **both Treasurer and Chair** with:
     - Live Paid Seats + Comps/Adjustments = **Final Guaranteed Headcount**
     - Combined dietary summary (Square attendees + comp dietary notes)
     - Direct link to `https://apwann.org/board/#headcount`
3. **T-3 days (or `headcountDueAt` date) — 4:30 PM PT (Safety Net):**
   - Checks `sentAt` on the authoritative `Headcount` Sheet row.
   - If `sentAt` is still `null`, sends a short reminder to Treasurer (CC Chair) 30 minutes before the 5:00 PM deadline. If already marked sent, stays completely silent.
4. **T+1 day — Friday 9:00 AM PT (Day after luncheon):**
   - Emails Chair a post-luncheon wrap-up digest: registered vs. checked-in count, feedback responses so far, and direct links to run `Make certificates + Gmail drafts` and `Draft sponsor thank-you emails`.

**Board UI (`apwann.org/board/#headcount`):**
- Shows live Square breakdown (by ticket type + dietary list) side-by-side with editable adjustment rows (add/remove/edit count & dietary note; saves directly to authoritative Sheet + invalidates KV cache).
- **"Open Venue Email (Treasurer)"** button: opens a concise `mailto:` link (kept well under Outlook's ~2 KB URL cap — summarizing final guaranteed total, brief breakdown, dietary count/link, and `To:` fixed venue/caterer email + `Cc:` Chair email).
- **"Copy Email Text"** button for full dietary/AV text webmail fallback, plus an optional **"Send via SES (Treasurer)"** action for one-click verified delivery without URL length limits.
- **"Mark Sent to Venue"** button: logs `sentAt` + authenticated officer email (from Cloudflare Access JWT), immediately disarming the 4:30 PM safety nudge and showing a green badge `"Sent by kelly.dustin@... at 3:42 PM"`.

### 3B. Deployment #5 — Nevada Chapter Social Promo Cards
**Operational rule:** The **Nevada Chapter** handles social media posting; the branch generates polished cards + copy-paste captions and delivers them cleanly to the Chapter social contact.

- **Puppeteer generator (`build/social.mjs` in `northern-cards`):**
  - Renders **1200×628** (LinkedIn/Facebook) and **1080×1080** (Instagram/square) PNGs:
    1. **Luncheon Promo Card:** Event title, date/time, venue, speaker + topic (from `event-details.json`), sponsor logos fetched from **R2** (or sponsor names until Phase 5C logos arrive), and Register QR code.
    2. **Jobs Highlight Card (weekly):** Top 4–5 newly posted Northern Nevada public works roles fetched over **HTTPS** from the published `apwa-nn-jobs-board` `jobs.json` URL (never a local sibling path) + jobs board QR.
  - Hash-gated (`build/social.hash`) just like `render.mjs` and `tents.mjs` so Chrome only runs when content changes.
  - Uploads generated PNGs to **Cloudflare R2** (not committed to git) and writes `promo.json` containing R2 image URLs and pre-formatted copy-paste captions (with registration URL, speaker credit, sponsor mentions, hashtags).
- **Delivery (`apwann.org/board/#promo` + Apps Script Gmail Draft):**
  - Displays preview thumbnails, 1-click PNG download, and 1-click "Copy Caption".
  - **Auto-created Gmail Draft:** Because consumer `APWANN.Chair@gmail.com` does not support Service Account domain-wide delegation, when a new luncheon promo card is built (or on clicking **"Create Chapter Email Draft"** on `#promo`), the Worker calls an **Apps Script Web App endpoint running as `APWANN.Chair@gmail.com`** that creates or updates a stored `draftId` per event addressed to `CHAPTER_SOCIAL_EMAIL` (from Script Property), attaching the 1200×628 + 1080×1080 PNGs from R2 with the ready-to-post caption in the body. Chair reviews in Gmail Drafts and clicks Send.

---

## Phase 4: Bulk Email Modernization (Amazon SESv2 + `/board/#email`)

- **Why:** Retires the 500/day personal Gmail ceiling, eliminates unverified OAuth/Windows-only friction for chapter blasts, adds RFC 8058 1-click unsubscribe, and cleans bounced addresses automatically.
- **Setup:** Verify `apwann.org` in Amazon SES (`us-west-2`), request production access (sandbox exit), configure SNS topic → `POST https://apwann.org/api/webhooks/ses` for hard bounces and complaints. Drop SES open/click tracking pixels and link-wrapping to protect `.gov` municipal deliverability (use GoatCounter for engagement telemetry).
- **Board Compose UI (`apwann.org/board/#email`):**
  - **Monthly Newsletter mode:** Auto-assembles Chair's note + headshot/signature (from R2) + next luncheon (`events.json` + `event-details.json`) + new jobs since last issue (`jobs.json`) + last luncheon sponsor thanks & **R2** logos (`Sponsors List`).
  - **Ad-hoc Announcement mode:** Clean rich-text composer + optional `.ics` calendar link + audience selector:
    - `All Members` (`APWA Members > Members`)
    - `Board Only` (`officers.yml`)
    - `Unregistered Members` (Members minus emails already registered for the next luncheon on Square — eliminates nagging people who already bought tickets!)
  - **Strict safety flow & Free-tier batching:** `Live Preview` → `Send Test to Myself` → confirmation modal showing exact recipient count & subject → `Send Batch`. Uses **SESv2 `SendBulkEmail`** (up to 50 destinations per subrequest with per-recipient signed `List-Unsubscribe` replacement tags) backed by D1/KV batch state so large blasts stay well within Cloudflare Workers Free tier (50 subrequests / 10 ms CPU).
- **Automated list hygiene:**
  - **POST-only RFC 8058 unsubscribe:** `GET /api/public/unsubscribe?token=<hmac>` renders a simple confirmation page whose button submits `POST`; only `POST /api/public/unsubscribe?token=<hmac>` (`List-Unsubscribe-Post: List-Unsubscribe=One-Click`) removes the email from `APWA Members > Members` and logs to `Sign-ups` — preventing `.gov` link scanners from mass-unsubscribing members on `GET` prefetch.
  - **SNS-verified bounce webhook:** `POST /api/webhooks/ses` validates AWS SNS `SigningCertURL` (`sns.<region>.amazonaws.com`) and RSA message signature before moving hard-bounced addresses to `Bounced` in `APWA Members` (with bounce reason & date) and notifying Chair in a monthly summary.
- **`ListSender` role:** Remains maintained (with Phase 1C automated releases) strictly for personal/work Outlook lists.

---

## Phase 5: Member & Program Self-Service Portals (Deployments #2, #3, #4)

### 5A. Deployment #2 — Self-Service Past-PDH Lookup (`apwann.org/pdh`)
- **Scope:** All certificates issued by `certificates.gs` onward (plus backfilled pre-cutover rows).
- **Data flow & prerequisites:**
  - Share the `APWA PDH Certificates` Google Drive folder (Viewer role) with the Google Service Account email (`GOOGLE_SA_KEY`) so the Worker can stream PDFs privately.
  - `certificates.gs` appends/syncs each issued certificate row (`cert_id`, `email_lower`, `name`, `event`, `date`, `topic`, `pdh`, `drive_file_id`, `issued_at`) into a master `PDH Index` tab (and/or POSTs to Worker D1 index) whenever `Make certificates` runs.
  - Snapshot per-luncheon stats AND backfill `PDH Index` **before** `certArchiveEvent_` deletes rows from `Luncheon Registration`, so archived luncheons are never dropped from Phase 6 joins or historical PDH lookups.
- **Public flow (`apwann.org/pdh`):**
  1. Member enters email + completes Turnstile check.
  2. Worker always displays generic confirmation (*"If we have PDH certificates on file for that address, check your email"*) — never leaks membership or attendance.
  3. If matching rows exist, Worker sends an SES email with a **15-minute signed magic link** (`apwann.org/pdh?token=...`).
  4. Opening the magic link displays a printable **PDH Attendance Summary** grouped by calendar year (total hours per year + table of events, topics, Cert IDs) and per-certificate **Download PDF** buttons backed by `GET /api/public/pdh/pdf?token=...&cert=...`.
  5. `/api/public/pdh/pdf` enforces a strict `(token.email_lower, cert_id)` ownership check (blocking IDOR enumeration against sequential `NN-YYYYMMDD-001` IDs) and keys any R2 PDF cache by **`drive_file_id`** (not `cert_id`, so re-issuing a certificate never serves a stale cached PDF).

### 5B. Deployment #3 — Speaker & Topic Proposal Portal + Speaker Kit (`apwann.org/speak`)
- **Public intake (`apwann.org/speak`):**
  - Displays the **top 6–8 requested topics** from `Luncheon Registration > Feedback` (`Topics wanted` column) under strict **opt-in Board allowlisting** (only explicitly approved topics and vetted headshots appear publicly).
  - Form (Turnstile-protected): Name, credentials, organization, email, phone, proposed title, short abstract, 2–3 learning objectives (for PDH documentation), preferred months, AV/equipment needs, optional headshot upload (to R2).
  - Writes to a new `Speakers` Google Sheet (`Status: Proposed`) and emails Chair/Program Lead (Reply-To speaker).
- **Board pipeline (`apwann.org/board/#speakers`):**
  - Status dropdown: `Proposed → Reviewing → Confirmed → Scheduled → Completed / Declined`, plus assigned Luncheon dropdown.
  - **One-click Speaker Kit (when `Scheduled`):**
    1. Copyable **Square Online description block** (`Topic: ...\nSpeaker: ...\nPDH: 1.0`).
    2. Pre-filled **Speaker Confirmation & Logistics Email** (`mailto:` or Apps Script Gmail draft) with venue address, schedule, AV confirmation, and `.ics` calendar invite.
    3. **Cross-feature tie-in:** Automatically registers the speaker(s) in Deployment #1's **Monday Venue Headcount Comps** list for that luncheon (cross-checked against paid Square orders to avoid double-counting).
    4. Post-luncheon: adds a **Presenter PDH Certificate + Thank-You** row option in `certificates.gs`.

### 5C. Deployment #4 — Sponsor Payment & Logo Self-Service Loop
**Operational rules:** Single flat sponsorship amount (configurable in Settings, overridable per sponsor); supports **both Square Invoices and Check** payments; uses an immutable **`Sponsor ID` / `Invoice ID`** column on `Sponsors List` (replacing brittle `spRowKey_` timestamps/emails/event IDs).

- **Board Sponsors Upgrade (`apwann.org/board/#sponsors`):**
  - Editable `Amount` field (defaults to flat sponsorship fee from Settings) and immutable `Sponsor ID` / `Invoice ID` tracking.
  - Action buttons when moving `Inquiry → Confirmed`:
    - **"Confirm & Send Square Invoice":** Worker creates/finds Square Customer → creates & publishes Square Invoice via Square Invoices API (due 7 days before luncheon, metadata linking immutable `Sponsor ID`) → stores `Invoice ID` on `Sponsors List` → sends confirmation email with both the **Square Invoice link** and a tokenized **Logo Upload link**.
    - **"Confirm (Paying by Check)":** Sets Status `Confirmed`, notes `Check`, and sends/drafts confirmation email with check mailing instructions + tokenized **Logo Upload link**.
  - **Auto-`Paid` Square Webhook:** On `invoice.payment_made`, Worker matches on immutable `Sponsor ID` / `Invoice ID`, updates `Sponsors List` (`Status = Paid`, `Amount = paid_amount`, `Notes` updated with receipt date), refreshes sponsor cache, and emails Chair, Treasurer, and Sponsor Contact. Manual `Paid` dropdown stays available for check payments.
- **Self-Service Logo Upload (`apwann.org/sponsor/logo?token=...`):**
  - Per-sponsor HMAC-signed token (expires 30 days after the sponsored luncheon).
  - Browser converts/resizes PNG, JPG, WebP, or SVG logos **client-side via `<canvas>`** into a transparent-friendly `<200 KB` PNG *before* upload (respecting the Worker Free-tier 10 ms CPU cap and avoiding server-side SVG parsing risk).
  - Worker verifies PNG magic bytes (`\x89PNG\r\n\x1a\n`) and `<200 KB` byte limit only, then saves **solely to Cloudflare R2** (`logos/<slug>.png`) — dropping the personal Google Drive upload (`403 storageQuotaExceeded` via Service Account).
  - Updates `Logo` column on `Sponsors List` Sheet to `"Uploaded"` (with R2 key/URL).
  - **Downstream payoff:** `tents.mjs` (table tents), `social.mjs` (Chapter promo cards), and `/board/#email` (monthly newsletter) all automatically render the sponsor's actual logo directly from R2!

---

## Phase 6: Deployment #6 — Executive Dashboard & Treasurer / PACE Report (`apwann.org/board/#stats`)

- **Automated data collector (Worker nightly cron + manual "Refresh Stats" button):**
  - **Square Finances:** Pulls Orders, Payments (exact processing fees), Refunds, and Payouts per luncheon (**excluding sponsorship invoice orders** from ticket counts and ticket P&L) → writes per-luncheon financial rows (`Gross Tickets`, `Square Fees`, `Refunds`, `Net Ticket Revenue`, `Sponsor Revenue`, `Total Net`) to a new `FY Summary` tab in `Luncheon Registration` (or dedicated `APWA FY Dashboard` Sheet).
  - **Attendance & Operations:** Joins `Attendees` vs. `Check-ins` (including pre-archive snapshots so archived luncheons are retained) for `Registered`, `Checked In`, `No-Show %`, `Member vs. Non-Member`, and `Walk-ins`.
  - **Quality & Growth:** Joins `Feedback` averages, `PDH Index` hours issued, `APWA Members` net listserv growth (`Sign-ups` tab), `apwa-nn-jobs-board` postings count, and **GoatCounter** scan/engagement counts (`GOATCOUNTER_API_TOKEN`; no SES open/click tracking).
- **Board UI (`apwann.org/board/#stats`):**
  - Fiscal Year selector (`FY 2026–2027`, etc.).
  - KPI tiles + trend charts (clean lightweight inline SVG—zero heavy chart libraries) for attendance, no-show rate, net P&L, sponsorship progress, and speaker ratings.
  - **1-Click "Export Annual Branch / PACE Report":** Generates a print-ready HTML/PDF executive summary + downloadable CSV bundle formatted for Nevada Chapter Board meetings, Treasurer reconciliation, and APWA PACE Award applications.

---

## Cross-Cutting Security, Reliability & Handoff Controls

1. **Secrets hygiene:** Zero secrets in git; all API keys (`SQUARE_TOKEN` with `INVOICES_WRITE`, `CUSTOMERS_WRITE`, `PAYOUTS_READ` scopes, `SQUARE_WEBHOOK_SIGNATURE_KEY`, `GOOGLE_SA_KEY`, `SES_ACCESS_KEY`, `SES_SECRET_KEY`, `TURNSTILE_SECRET`, `CLOUDFLARE_API_TOKEN`, `CLASPRC_JSON`, `GOATCOUNTER_API_TOKEN`) live exclusively in Cloudflare Worker Secrets and GitHub Actions Secrets.
2. **Dead-man alerting:** Every scheduled Worker cron and GitHub Action emails `APWANN.Chair@gmail.com` (or opens a GitHub issue) on failure—nothing fails silently.
3. **Living `HANDOFF.md`:** Each phase updates `HANDOFF.md` with any new Cloudflare/AWS/Square secrets (`SQUARE_TOKEN` expanded scopes, `APWA PDH Certificates` Drive folder SA Viewer share, GCP OAuth Production mode, `apwann.org` Turnstile allowlist), annual checklist items, and recovery procedures.
4. **Testing discipline:** Every Worker route, webhook verifier (SNS RSA + Square HMAC + retry/out-of-order/reconciliation), filter rule, and Apps Script module ships with offline unit tests running in CI before deploy.
