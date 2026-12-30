# Handing the chair tools to the next Branch Chair

Everything here should belong to the **chapter**, not to one person, so a new chair can take over by being given access, not by rebuilding. This file says what to hand over and what to change each new term. It holds no passwords or keys: those are only in the accounts named below.

## 1. Accounts to hand over

| Account | What lives there |
|---|---|
| **Google: APWANN.Chair@gmail.com** | The **APWA Members** Google Sheet (the listserv) and **APWA Board of Direction** Google Sheet, the listserv confirmation emails, the check-in Google Sheet (**Luncheon Registration**) and its **PDH Certificate** Apps Script project (the APWA PDH menu), the **APWA Check-In** Apps Script project at script.google.com (check-in web app, file `CheckIn.gs`, and `Certificates` for the board page's Certificates tab), the **APWA PDH Certificates** Drive folder, the certificate template and `signature.png`, the **Luncheon Archive** Drive folder (one Sheet per past luncheon), the **Newsletter Images** Drive folder (headshot, signature, sponsor logos), Gmail (certificate and newsletter drafts), and the Google Cloud project used by List Sender |
| **GitHub: APWANN-Chair** | This repository (cards, events, register page, table tents, attendee list), the jobs board (`apwa-nn-jobs-board`), the repository secrets below, and the GitHub Pages mirror of the site (older QR codes point at it) |
| **Square** (the account that runs apwa-northern-nevada.square.site) | Events and registrations. The `SQUARE_TOKEN` secret is an access token from this account |
| **GoatCounter: apwann-chair** | Card view counts (optional) |
| **Cloudflare** (free account, chapter email) | Most of the website. The domain **apwann.org**: its DNS and yearly renewal (next in **December 2027**). The two projects that publish every merge to `main`: **apwa-nn-site** (the pages) and **apwa-nn-api** (the Worker behind the board, forms and hourly jobs) with its secrets (below). **Access** (Zero Trust): who can open the board. The KV store **APWA_KV**: sponsor logos, invoices and their numbers, saved emails, newsletter signature and pictures, speaker headshots, copies of replaced Square listings. The Turnstile widget **APWA forms**: the spam check on the forms (README: Spam check) |

**The domain is the one thing that costs money and stops everything if it lapses:** the site, the board, and every QR code printed since it was set up. Check each fall that auto-renew is on and the card on file still works (Cloudflare > Manage Account > Billing).

- [ ] **During 2027, before the December renewal:** put the organization's card on the Cloudflare account.

For each Google, GitHub and Cloudflare account, before handing over:
- **Two-step verification and recovery:** make sure the sign-in code and the recovery email/phone are not only on the outgoing chair's personal phone. Add the new chair's phone, or a chapter-held one, then remove the old one.
- **Change the password** after the handover.

## 2. Secrets (GitHub > APWANN-Chair/northern-cards > Settings > Secrets and variables > Actions)

| Secret | What it is | How to replace it |
|---|---|---|
| `ATTENDEES_PASSPHRASE` | Lets the build read the sponsor list for the table tents. Nobody types it; the board signs in by email instead | Make a long random one each term and put the same value in the script property below |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Lets GitHub update the board's sign-in list when `officers.yml` changes | Cloudflare > My Profile > API Tokens |
| `CLASPRC_JSON`, `GAS_CHECKIN_SCRIPT_ID`, `GAS_CHECKIN_DEPLOYMENT_ID`, `GAS_CERTIFICATES_SCRIPT_ID` | Lets GitHub publish the Google Apps Script files | Section 7 |

The build also reads `R2_BUCKET`, `R2_PUBLIC_BASE`, `GAS_DRAFT_URL`, `DRAFT_API_KEY` and `CHAPTER_SOCIAL_EMAIL` if they are set. All are optional.

**Worker secrets** (Cloudflare > Workers & Pages > apwa-nn-api > Settings > Variables and Secrets). A new value takes effect at once.

| Secret | What stops without it |
|---|---|
| `SQUARE_TOKEN` | Registrations, sponsor invoices and sending descriptions to Square (scopes: section 7). From the Square Developer dashboard > the app > Credentials > Production access token; needed again if the Square account owner changes or the token is revoked |
| `SQUARE_WEBHOOK_SIGNATURE_KEY` | Instant updates from Square; the hourly update still runs |
| `GOOGLE_SA_KEY` | Everything read from or written to the Google Sheets and Drive |
| `DRAFT_API_KEY` | All email and Gmail drafts, PDH certificates and agendas made from the board. Same value as the script property |
| `PDH_TOKEN_SECRET` | The PDH certificate lookup page and each officer's board calendar address |
| `LOGO_TOKEN_SECRET` | Sponsors' logo upload links |
| `TURNSTILE_SECRET` | The spam check on the Worker's forms |
| `VENUE_EMAIL`, `VENUE_CONTACT` | The venue's address and name on headcount emails |
| `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | Posting to an officer's own LinkedIn |

**Script properties** (script.google.com > **APWA Check-In** > Project Settings > Script properties):

| Property | What it is | How to replace it |
|---|---|---|
| `ATTENDEES_PASSPHRASE` | The same value as the GitHub secret. It only reads the sponsor list | Change it together with the GitHub secret |
| `SPONSOR_EMAIL` | The sponsor contact (optional) | Type the new address |
| `TURNSTILE_SECRET` | Cloudflare Turnstile secret key for the forms' spam check (optional; deleting it turns the check off) | Cloudflare dashboard > Turnstile > APWA forms: copy the secret key (or make a new one there) and paste it into the property. Never put it in the repository |

## 3. Each new term (checklist)

- [ ] **officers.yml:** set `term:` and update the officers (names, roles, companies, phones, emails). The cards rebuild on their own. The board sign-in list follows `officers.yml`: someone removed loses the board within about 20 minutes, even if signed in. To cut someone off at once, also revoke their session (Cloudflare Zero Trust > My Team > Users > the person > Revoke).
- [ ] **Join the listserv QR** (`APWA_Northern_Nevada_QR.png`): opens the sign-up page, so nothing to change. The list is the **APWA Members** Google Sheet in the chapter Drive (Members tab, Paste List, Sign-ups log; README: Listserv sign-up). The board list is the **APWA Board of Direction** Google Sheet: update it for the new board.
- [ ] **New treasurer:** change the name and address in `CHECK_MAILING_ADDRESS` (`worker/wrangler.toml`), where sponsors mail checks, and pass on the `apwann.treasurer@gmail.com` account.
- [ ] **Fiscal year:** in `officers.yml` set `fiscal_year_end` (the sponsor form offers luncheon months up to it, and always at least the next 6 luncheons) and check `no_luncheon_months`.
- [ ] **Sponsors:** the Sponsor QR opens the sponsor page, so nothing to reprint. If the sponsor contact changes, set the `SPONSOR_EMAIL` script property in the **APWA Check-In** project (Project Settings > Script properties) and share the **Sponsors List** Google Sheet with them as an editor (not Luncheon Registration). Transfer ownership of the Sponsors List Sheet along with the other chapter files. Archive or clear old rows on its **Sponsors** tab if you like (README: Sponsors).
- [ ] **Newsletter:** built on `/board/#email` (README: Monthly newsletter). Open **Signature and pictures** there, put in the new chair's name, title, contact lines, headshot and handwritten signature, and save. Click **Preview Email** to check. Change the chapter Gmail's own signature too: other drafts use it.
- [ ] **Luncheon Archive:** nothing to change. After each luncheon's certificates are sent, run **APWA PDH > Archive a past event...** in the Luncheon Registration Sheet. Each event becomes its own Sheet in the **Luncheon Archive** Drive folder (next to that Sheet). Transfer ownership of that folder with the other chapter files.
- [ ] **Agendas:** make the new year's Drive folder and put its ID in the `AGENDAS_FOLDER_ID` script property in APWA Check-In (README: Board meeting agendas).
- [ ] **Feedback:** the **Feedback** and **Feedback summary** tabs in Luncheon Registration keep every response; nothing to change.
- [ ] **PDH certificates** (made on the board page's **PDH Certs** tab after each luncheon; the Sheet's **APWA PDH** menu is the backup, and still holds setup, the sample and archiving. The menu runs top to bottom in the order you use it: set up, prepare and make certificates, archive): on the Sheet's **PDH Settings** tab, change **Signed by** and **Signer title**. In the certificates Drive folder, replace `signature.png` with the new chair's signature (transparent PNG). Run **APWA PDH > Preview a sample certificate** to check.
- [ ] **Email wording:** the certificate email message on PDH Settings, and the new chair's Gmail signature in APWANN.Chair (Gmail > Settings > Signature; the drafts use it).
- [ ] **Rotate `ATTENDEES_PASSPHRASE`** (above), in both places. Nobody on the board needs to know it.

## 4. List Sender (retired)

List Sender was a Windows program for emailing a spreadsheet of addresses. The board's **Email** tab replaced it in December 2026: choose **People I Choose** there to use a spreadsheet or pasted addresses. Nothing here needs handing over.

- The code is kept, read-only, in the private repository **APWANN-Chair/ListSender**, and its homepage and privacy policy in **APWANN-Chair/listsender-site**. To change either, unarchive it first (Settings > General).
- Copies already installed still work. They sign in through the Google Cloud project owned by APWANN.Chair@gmail.com. Do not delete that sign-in, or listsender-site and its `google-site-verification` tag, while anyone uses the program.
- Its old messages (`.lstmpl` files) were moved to the board's Email tab (**Saved announcements**).

## 5. Things that stop quietly

- **A rebuild can fail on the publishing step** with "No artifacts named github-pages were found": a temporary GitHub fault. Start **Actions > Build cards > Run workflow** again (do not use "Re-run failed jobs").

- **GitHub pauses scheduled workflows** in a repository with no activity for 60 days. The hourly cards build and the weekly jobs board usually commit often enough, but if events, tents or the jobs board stop updating, open the repository's **Actions** tab and click **Enable workflow**.
- **The Square token** can be revoked or expire if the Square account changes. After about 6 hours without an update the Worker emails the chair, the board's **Attendees** tab says registrations are out of date, and the daily **Watch the site** check on GitHub fails.
- **Watch the site** (Actions tab, every morning) checks that apwann.org answers and that registrations are still updating. When it fails, GitHub emails whoever last changed the schedule line in `.github/workflows/watch.yml`, so a new chair should edit that line once (any small change of time).
- **Apps Script authorizations** belong to whoever ran them. If a different Google account starts running the Sheet's menu, it asks for permission once.

## 6. Where the instructions are

- **README.md:** cards, events, register page, table tents, attendee list, check-in, and the PDH certificates (install, after each luncheon, Square description format).
- **build/certificates.gs** and **build/checkin.gs:** a note at the top of each says where it goes in Apps Script.
- **apwa-nn-jobs-board** README: the jobs board.

## 7. Phase 2 operations (`apwann.org`, Cloudflare Access, Square, `clasp`)

- **Domain, Pages & Turnstile:** The branch domain **`apwann.org`** is hosted on **Cloudflare** (project **apwa-nn-site**) with GitHub Pages kept as a mirror (`_site/` excludes `build/`, `gas/`, `worker/`). Ensure **`apwann.org`** is listed in the Cloudflare Turnstile widget's hostname allowlist alongside the GitHub Pages hostname.
- **Cloudflare Access:** `/board/` and `/api/board/*` are gated by Cloudflare Access for officers in `officers.yml` plus `APWANN.Chair@gmail.com` (and optional per-officer `access_email` overrides). Sync policy updates after officer changes with `worker/scripts/sync-access-policy.mjs`.
- **Square token & webhooks:** `SQUARE_TOKEN` requires expanded scopes (`ORDERS_READ`, `PAYMENTS_READ`, `CUSTOMERS_READ`, `CUSTOMERS_WRITE`, `INVOICES_WRITE`, `PAYOUTS_READ`, `ITEMS_READ`, `ITEMS_WRITE`), and `SQUARE_WEBHOOK_SIGNATURE_KEY` is required to verify Square webhook signatures.
- **`clasp` & Actions secrets:** Keep the Google Cloud OAuth consent screen used by `clasp` in **Production** mode (so refresh tokens do not expire every 7 days). Required GitHub Actions secrets: `CLASPRC_JSON`, `GAS_*_SCRIPT_ID`, `GAS_CHECKIN_DEPLOYMENT_ID` and `CLOUDFLARE_API_TOKEN`.
- **Tests before publishing:** every pull request shows a **Tests** check; merge only when it is green. Cloudflare runs `bash build/check.sh` first too, so a failing test stops the publish and the site stays as it was. On Cloudflare that is the start of each project's build command (Settings > Build):
  - **apwa-nn-api:** root directory `/worker`, build command `bash ../build/check.sh worker`, deploy command `npx wrangler deploy`.
  - **apwa-nn-site:** root directory `/`, deploy command `npx wrangler deploy --assets=_site --name=apwa-nn-site --compatibility-date=2026-01-01`, and this build command:

    ```
    bash build/check.sh && mkdir -p _site && git ls-files -z | grep -zv -E '^(build/|gas/|worker/|\.github/|\.git)' | xargs -0 cp --parents -t _site
    ```
- **Security headers:** `_headers` in the main folder; Cloudflare adds them to every page. The content policy there is in force: a page can only load scripts, and send data, to the addresses it names. If something on a page stops working after a change, look in the browser console (F12) for "Content Security Policy" and add the missing address. The addresses the Worker uses are in `worker/src/site.js`.
- **Workflow actions** are pinned to exact copies. Once a month Dependabot opens one pull request with newer ones; merge it when **Tests** is green.
- **Putting data back:** a Google Sheet or Doc: **File > Version history**. The website or the Worker: Cloudflare > the project > **Deployments** > an earlier version > **Rollback**, then fix `main`, because the next merge publishes again. A Square description: the earlier listing is kept in KV for 180 days as `square-backup:<item>:<version>`. Logos and invoices are also in the chapter's **Sponsors** Drive folder. Saved emails and newsletters: see **Copies in Drive** in section 9; a saved message's `.html` file also holds the board's own data for it (`board-message`), so it can be put back exactly. The rest: **Website backup** below.
- **Website backup:** once a week the Worker saves what it keeps only in Cloudflare KV to a private **Website Backup** folder in the chapter's Drive, and keeps the newest eight files. In them: invoice numbers, the email signature and pictures, saved messages (while they fit), which jobs were announced, which Square listing belongs to which month, and the earlier versions of Square descriptions. Speaker headshots are in **Speaker Headshots** there, named by the Speaker ID in the **APWA Speakers** Sheet. LinkedIn sign-ins are left out: connect again. The folder is found by its ID (`BACKUP_FOLDER_ID` in `build/checkin.gs`; a script property of that name overrides it), so it can be renamed or moved, but do not share it: the files hold email addresses. If it is deleted, a new one is made. If no copy could be made for two weeks, the chapter Gmail gets an email.
  - **To put it back:** download the newest `Website backup ....json` and, in the `worker` folder, run `npx wrangler kv bulk put "<file>" --binding APWA_KV --remote`. It replaces every value in the file with the older one. To put back only some, first delete the others from the file (it is a list of `key` and `value`). Before restoring `invoice-next:26/27`, check the last number used in **Sponsors > Invoices**, and set the value to the number after it.
  - **One headshot:** `npx wrangler kv key put "speakers/SPK-....png" --path "<file>" --metadata '{"type":"image/jpeg"}' --binding APWA_KV --remote` (`image/png` for a .png file; the key always ends in .png).

## 8. Phase 3 operations (Headcount workflow & Chapter social promos)

### Config & secrets

| Name | Where it lives | What it configures |
|---|---|---|
| `CHAIR_EMAIL` | Cloudflare Worker (`wrangler.toml` / Worker vars) | Branch Chair email address for T-14 audits, T+1 wrap-ups, headcount CC, and nudges (`apwann.chair@gmail.com`, the shared chapter account, so it stays the same when the chair changes) |
| `TREASURER_EMAIL` | Cloudflare Worker (`wrangler.toml` / Worker vars) | Branch Treasurer email address for Monday 3:00 PM / 4:30 PM PT headcount emails and safety nudges, and replies to sponsor confirmations (`apwann.treasurer@gmail.com`, passed on to each new treasurer) |
| `VENUE_NAME` | Cloudflare Worker (`wrangler.toml` / Worker vars) | Fixed luncheon venue & caterer name shown on `/board/#headcount` and in the headcount email |
| `VENUE_EMAIL` | Cloudflare Worker (`wrangler.toml` / Worker vars or secret) | Venue/caterer contact address pre-filled in `To:` for **Open Venue Email (Treasurer)** |
| `VENUE_NOTES` | Cloudflare Worker (`wrangler.toml` / Worker vars) | Default AV/setup notes (podium, lavalier mic, projector screen) pre-filled for new events |
| `CHAPTER_SOCIAL_EMAIL` | `APWA Check-In` Script Properties | Nevada Chapter social media contact address pre-filled in `To:` on Promo Gmail drafts |
| `DRAFT_API_KEY` | Cloudflare Worker Secret (`wrangler secret put DRAFT_API_KEY`) & `APWA Check-In` Script Properties | Shared secret authenticating Worker `POST` calls to `APWA Check-In` : `op: 'draft-email'` creates/updates Gmail drafts and `op: 'send-email'` sends single emails from `APWANN.Chair@gmail.com` (section 9) |
| `CHECKIN_URL` | Cloudflare Worker (`wrangler.toml`) | The `APWA Check-In` web app address; must match `checkin_url` in `officers.yml` (a build test checks) |
| `R2_PUBLIC_BASE` | Cloudflare Worker vars & GitHub Actions vars/secrets | Public HTTPS base URL for the `apwa-nn-assets` Cloudflare R2 bucket serving generated social promo PNGs |

### Monday 3:00 PM PT Treasurer headcount workflow & 4:30 PM safety nudge

- **Deadline & holiday shift:** Thursday luncheons require a final guaranteed headcount by **Monday 5:00 PM PT** (COB). When that Monday is a federal holiday (for example MLK Day), the deadline and automated nudges shift to **Tuesday** via the event's `Headcount Due At` (`headcountDueAt`) field—editable on `/board/#headcount` or in the `Headcount` tab of **Luncheon Registration**.
- **3:00 PM PT headcount email:** Two hours before the 5:00 PM PT deadline, the Worker cron emails both the **Branch Treasurer** (`role: "Branch Treasurer"` in `officers.yml`) and the **Branch Chair** with live Square paid seats (excluding `OPEN` carts and sponsorship invoices), `Headcount` Sheet adjustments, combined dietary notes, and a direct link to `/board/#headcount`.
- **Treasurer review & send (`/board/#headcount`):**
  1. Review live Square seats (by ticket type) and edit **Comps & Adjustments** (speakers, sponsor comps, board/guests, walk-in buffer; comp emails matching a paid Square order are automatically flagged and excluded so they are not double-counted), Venue/AV Notes, or `Headcount Due At`, then click **Save adjustments**.
  2. Click **Open Venue Email (Treasurer)** for a concise `mailto:` link (< 1800 chars, pre-filled `To:` `VENUE_EMAIL`, `Cc:` Chair) or **Copy Full Email** for the complete itemized dietary list and AV notes.
  3. Click **Mark Sent to Venue** once sent. This records `Sent by <email> at <time>` on the authoritative `Headcount` Sheet row and immediately disarms the 4:30 PM safety nudge. Unsaved changes are saved first. If the total or the venue notes change afterwards, the page says so and the 4:30 PM reminder goes out again.
- **4:30 PM PT safety nudge:** Thirty minutes before the 5:00 PM PT deadline, the Worker checks `sentAt` on the `Headcount` tab. If `sentAt` is still empty, it sends a short reminder to the Treasurer (CC Chair); if already marked sent, it stays silent.

### Social cards and LinkedIn (`/board/#promo`)

- **Card generation:** `build/social.mjs` (hash-gated) renders `1200×628` (LinkedIn/Facebook) and `1080×1080` (Square/Instagram) PNG cards for the upcoming Luncheon and weekly Jobs highlights into `social/` (published at `apwann.org/social/`; also uploaded to R2 if that is set up), and writes `promo.json` with image links and ready-to-paste captions.
- **Promo Gmail drafts:** the **Create Chapter Email Draft** button was removed on 2026-12-26 because the chair runs social media. The Apps Script op `draft-email` is still used for other Gmail drafts.
- **Posting as the chapter's LinkedIn Page:** **Post as APWA Northern Nevada** downloads the square card, copies the caption and opens the Page; a Page admin adds them and posts. Doing it through the API needs LinkedIn's Community Management API, which is reviewed, limited to registered legal organizations with a commercial use, and requested on a separate app.
- **Posting to an officer's own LinkedIn:** **Connect my LinkedIn** (once, about every 60 days) then **Post to my own LinkedIn now**, which asks first and posts the square card and caption through LinkedIn's API (`worker/src/linkedin.js`). It needs the Worker secrets `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET` from the chapter's LinkedIn app (products: Share on LinkedIn, and Sign In with LinkedIn using OpenID Connect; redirect URL `https://apwann.org/api/board/linkedin/callback`). Without them, **Post on my own LinkedIn** downloads the picture and copies the caption instead. LinkedIn retires API versions after about a year: raise `LINKEDIN_VERSION` (YYYYMM) if posting starts failing.

## 9. Email: the chapter Gmail

**How email goes out.**

- **Single emails** (luncheon audit, headcount and wrap-up emails, PDH links, speaker and sponsor messages, **Send Test to Myself**) go from the Worker to the `APWA Check-In` Apps Script, which sends them from `APWANN.Chair@gmail.com`. It needs `CHECKIN_URL` in `worker/wrangler.toml` and the same `DRAFT_API_KEY` on the Worker and in the script's Script Properties.
- **Limits:** 50 website emails a day and 5 recipients each (`SEND_DAILY_MAX`, `SEND_MAX_RECIPIENTS` in `build/checkin.gs`). Google allows a regular Gmail account about 100 recipients a day from Apps Script, shared with the listserv confirmations.
- **Sponsor thank-yous** are saved as drafts in the chapter Gmail at 9 AM the morning after the luncheon, for sponsors marked **Paid**. Review, send, then mark them Thanked. `SPONSOR_THANKS_MODE = "send"` in `worker/wrangler.toml` sends them instead (README: Sponsors).
- **Newsletters and announcements to the list:** `/board/#email` saves one draft in the chapter Gmail with the audience in Bcc; review it there and click Send. The **Test** audience puts only the chapter address on the draft. Messages kept with **Save as…** (newsletters and announcements each have their own list) are shared by the officers and stored in the Worker's KV (`APWA_KV`), with a copy in Drive (below); attachments and ticked people are not kept with them. Gmail allows about 500 recipients a day; the page warns from 450.
- **Who gets it:** besides the whole list, the board and people not yet registered, **Registered for a Luncheon** (everyone whose Square registration has an email address) and **People I Choose**: tick names on the members list, or add a spreadsheet (.xlsx, .csv, .txt) or pasted addresses. The file is read in the browser and not uploaded; only the ticked addresses are sent to the Worker, and nothing keeps them. The page points out addresses that are not on the listserv, because someone who left it may still be in an old file.
- **Copies in Drive:** each saved message, and each newsletter or announcement saved as a draft (not the **Test** audience), is copied to the chapter's Drive: **Newsletters** by year and month (**2027 > 01 January**: the month its name or subject gives, such as "January 2027", or else the month it was saved), **Ad-Hoc Templates** (saved announcements) and **Ad-Hoc Announcements** (the ones made into drafts, by year and month), inside the folder whose ID is `EMAILS_FOLDER_ID` in `build/checkin.gs`. Its name does not matter; to use another folder, set the script property `EMAILS_FOLDER_ID`. The PDF is for reading. To put a saved one back on the board, choose **Import from Drive** on the Email tab, pick it from the list, then **Save as…**; add attachments again. (The list has the `.html` files in **Newsletters** and **Ad-Hoc Templates**; one from another chapter can be opened by putting it in **Ad-Hoc Templates**. Pages whose name starts with a date are copies of drafts, only for reading.) To reuse one without the website, download the `.html` file, open it and copy the text into Gmail. Recipients and attachments are not in the copies; the sent email in Gmail has both. Deleting a message on the board leaves its copy. A copy that fails is tried again every hour.
- **Long lists:** **Split a long list** saves several drafts, so half can be sent today and half tomorrow. **Copy Addresses** copies the audience for another mail program.
- **Photos:** up to 4 in an announcement or in the newsletter's news.
- **What the board adds:** the signature lines, headshot and handwritten signature saved under **Signature and pictures** (KV `email:look`), and sponsor logos uploaded on the Sponsors tab. Until the first save there, they come from the chapter Gmail and the **Newsletter Images** Drive folder; after it, Drive is only asked for a logo nobody uploaded.
- **New jobs only:** the board remembers which jobs its last newsletter to All Members listed (KV `newsletter:jobs`); saving again within 14 days keeps the same jobs.
- **Calendar event:** adds an `.ics` file plus Google and Outlook links, starting from the next luncheon (Reno time). It can be all day or several days, and can repeat (daily, weekdays, weekly, every 2 weeks, monthly, yearly) with chosen months, skipped dates and an end. It is a published event, so addresses stay private. For **Board Only**, the officer can also ask for an RSVP (a real invitation; replies come to the chapter Gmail) or put recipients on **To**; both show the addresses to everyone, so the Worker refuses them for any other audience.
- **Attachments:** up to 10 files, 10 MB together (PDF, Office, pictures, CSV, text), added to the test and the draft. The page forgets them on reload.
- **Look of the newsletter:** `worker/src/email-composer.js` (logo, promo card of the next luncheon, headshot, handwritten signature, signature lines).
- **Saved messages:** subject, text, audience and calendar event under a name, shared by all officers (KV `email:saved`, up to 50). Attachments are not kept.
- **Unsubscribe link:** everyone gets the same copy, so it opens `apwann.org/join/?leave`.
- **Bounced addresses** are not removed automatically; delete them from **APWA Members** by hand.
- **PDH lookup** (`/pdh/`) also needs the `PDH_TOKEN_SECRET` Worker secret (section 10). Without it the page says the lookup is not available and gives the chair's email.
- **Past presentations** (`/luncheons/`) come from the private **PowerPoints** folder in the chapter's Drive. If the folder is ever replaced, share the new one with the Worker's Google service account as Viewer and put its ID in `SLIDES_FOLDER_ID` (`worker/wrangler.toml`). Only files whose name starts with a date are public (README, **Past luncheons and the calendar**).
- **Calendars:** the public luncheon calendar (`calendar.ics`) is made by the hourly build from Square and `no_luncheon_months`. The board meeting calendar is private to each officer: it follows the officer list in `officers.yml`, so a new officer subscribes from the Board Portal, and one who leaves stops getting updates. Its time, place and moved dates are the KV entry `board-meeting`, set on the Agenda tab and included in the weekly backup.
- **To stop website email,** set `CHECKIN_URL = ""` in `worker/wrangler.toml` and merge.

### Board UI safety workflow (`/board/#email`)

- **Preview, test, draft:**
  1. **Preview** (`POST /api/board/email/preview`) renders the email inside a script-disabled `<iframe sandbox="" srcdoc="...">` and displays the exact `N recipients` count badge.
  2. **Send Test to Myself** (`POST /api/board/email/test`) unlocks after Preview and sends a single test copy only to the signed-in officer's Cloudflare Access email.
  3. **Save Draft in Chapter Gmail** (`POST /api/board/email/draft` with `{ expectedCount }`) unlocks after Preview and locks again when any form input changes. It never sends. If the list changed since the preview, it asks for a new one.

## 10. Phase 5: PDH lookup, Speaker portal, and Sponsor invoicing/logos

Phase 5 adds three self-service workflows — past PDH certificate lookup (`/pdh/`), speaker & topic proposals (`/speak/` + `/board/#speakers`), and sponsor invoicing & self-service logo uploads (`/sponsor/logo/` + `/board/#sponsors`).

### Google Drive & Sheets sharing

- **Share `APWA PDH Certificates` Drive folder (Viewer):** In Google Drive (`APWANN.Chair@gmail.com`), share the **`APWA PDH Certificates`** folder with the Google Service Account email from `GOOGLE_SA_KEY` using **Viewer** access. The Worker needs read access to this folder to stream PDH certificate PDFs privately through `/api/public/pdh/pdf` (with per-recipient email ownership checks and R2 caching keyed by `drive_file_id`).
- **`APWA Speakers` Google Sheet:** In the chapter's **Speaker Presentations** Drive folder, already shared with the Google Service Account as **Editor**. It holds `/speak/` submissions and `/board/#speakers` updates (`Speakers` tab). Uploaded headshots are kept in Cloudflare KV and shown only on the board.

### Config & secrets (`wrangler.toml` / Worker Secrets / GAS Script Properties)

| Name | Where it lives | What it configures |
|---|---|---|
| `SPEAKERS_SHEET_ID` | Cloudflare Worker (`wrangler.toml` / Worker vars) & GAS Script Properties | Google Sheet ID holding speaker proposals (`Speakers` tab) |
| `SPONSOR_FLAT_FEE` | Cloudflare Worker (`wrangler.toml` / Worker vars) | Default flat sponsorship fee in USD (`400`), filled in on `/board/#sponsors` until an amount is saved for that sponsor |
| `CHECK_MAILING_ADDRESS` | Cloudflare Worker (`wrangler.toml` / Worker vars) | Chapter mailing address included in check-payment confirmation emails when confirming a sponsor via **Confirm (Check)** |
| `SPONSOR_BENEFITS` | Cloudflare Worker (`wrangler.toml` / Worker vars) | What a sponsor gets, listed in the Square invoice's description; separate with semicolons |
| `CHECK_PAYABLE_TO` | Cloudflare Worker (`wrangler.toml` / Worker vars) | Who sponsor checks are made out to (`APWA Northern Nevada`), on Square invoices and check confirmations |
| `SPONSOR_CC_EMAIL` | Cloudflare Worker (`wrangler.toml` / Worker vars) | Addresses copied (Cc) on every sponsor confirmation email, separated by commas (`apwann.admin@gmail.com`, `apwann.treasurer@gmail.com`); the sponsor can see them |
| `PDH_TOKEN_SECRET` | Cloudflare Worker Secret (`wrangler secret put PDH_TOKEN_SECRET`) | HMAC-SHA256 signing secret for 15-minute `/pdh/` magic-link tokens and `/api/public/pdh/pdf` downloads. Each officer's board calendar address is also made from it: change it and every officer has to subscribe again |
| `LOGO_TOKEN_SECRET` | Cloudflare Worker Secret (`wrangler secret put LOGO_TOKEN_SECRET`) | Signs the logo upload links in sponsor confirmation emails and on the board. Any long random text; changing it cancels links already sent. Without it, emails ask the sponsor to reply with the logo. Uploaded logos are kept in the Worker's KV storage (`APWA_KV`), shown at `/api/public/logos/`, and copied hourly to the **Sponsor Logos** folder beside the invoices in Drive (README: Sponsors) |

### Preserving history before archiving (`PDH Index` and `Event Snapshots`)

- **`PDH Index`:** Running **APWA PDH > Archive a past event...** (`certArchiveEvent_`) moves a past luncheon out of the active tabs in **Luncheon Registration** into its own Sheet in the **Luncheon Archive** Drive folder. To ensure archived luncheons never disappear from member PDH lookups, `certificates.gs` appends/syncs each issued certificate (`cert_id`, `email_lower`, `name`, `event`, `date`, `topic`, `pdh`, `drive_file_id`, `issued_at`) into a master **`PDH Index`** tab whenever certificates are generated (and via backfill before archiving).
- **`Event Snapshots`:** Before `certArchiveEvent_` removes a past luncheon's rows from **Luncheon Registration**, it writes an immutable per-event summary row into the **`Event Snapshots`** tab (registered count, checked-in count, member/non-member split, walk-ins, and event metadata) so historical attendance and annual/PACE metrics remain intact after archiving.

### Board workflows (`/board/#sponsors` and `/board/#speakers`)

- **Sponsors (`/board/#sponsors`):** Displays each sponsor's `Amount`, `Invoice ID` badge (when invoiced), and `Logo` status (`Logo uploaded` with thumbnail preview, or `Logo pending`). On `Inquiry` (or uninvoiced `Confirmed`) rows in Worker mode, board members can edit the `$` amount and click **Confirm & Send Square Invoice** (`paymentMethod: 'square'`) or **Confirm (Check)** (`paymentMethod: 'check'`), revealing the Square Invoice link and copyable Logo Upload link while keeping the manual Status dropdown for checks and overrides. Square `invoice.payment_made` webhooks automatically mark invoiced sponsors `Paid` by matching immutable `Sponsor ID` / `Invoice ID`.
- **Speakers (`/board/#speakers`):** Manage speaker proposals (`Proposed`, `Scheduled`, `Completed`, `Declined`), assigned Luncheon, headshot approval, notes, and an Email button that saves a Gmail draft. **Edit** corrects what the speaker sent in (name, title, abstract, bio and the rest); the standard luncheon description follows, but one edited by hand, or already sent to Square, has to be updated too. A `Scheduled` speaker is added to the headcount once the luncheon is in Square, and the Email button's draft then has the calendar invite attached (as `application/ics`: Gmail's compose window hides `text/calendar` files) and calendar links. **Luncheon description** is written here first and then goes to Square: **Copy**, or **Send to Square** once `SQUARE_DESCRIPTION_SEND` in `worker/wrangler.toml` is on (the Square token needs `ITEMS_READ` and `ITEMS_WRITE`; the previous listing is kept in KV as `square-backup:<item>:<version>` for 180 days). Square does not let apps create events, so for a month with no event yet the board gives the name, third Thursday and times, links to the event to copy (`SQUARE_TEMPLATE_EVENT`), and takes the new event's link; **Send to Square** then fills it in while it is still hidden, after checking that its date is in the speaker's month.

## 11. Phase 6: Executive dashboard & Treasurer/PACE report

Phase 6 adds the **`/board/#stats`** Executive Dashboard and printable Annual / PACE Report so the Branch Chair and Treasurer can track fiscal-year performance and reconcile Square totals without manual spreadsheet rollups.

### Fiscal year, refresh schedule, and data sources

- **Fiscal year (`Jul 1 – Jun 30`):** Both `/board/#stats` and the Worker compute the default fiscal year in **Pacific time** (`America/Los_Angeles`) spanning **July 1 through June 30** (for example, `2026-2027` runs July 1, 2026 – June 30, 2027). Historical fiscal years are selectable from `fyOptions`.
- **Nightly 3:00 AM PT refresh & `FY Summary` tab:** A nightly Worker cron at **3:00 AM PT** recalculates fiscal-year metrics and writes/updates the **`FY Summary`** tab in the **Luncheon Registration** Google Sheet. Board officers can also trigger an immediate recalculation with **Refresh Stats** (`POST /api/board/stats/refresh`).
- **Archived luncheons (`Event Snapshots`):** Past luncheons moved out of active tabs by **APWA PDH > Archive a past event...** are read from the **`Event Snapshots`** tab in **Luncheon Registration**, preserving attendance, member/non-member splits, and historical event metrics after archiving.
- **Sponsorship invoice exclusion:** Square orders created for sponsor invoices are excluded from luncheon ticket revenue (`grossTickets`, `squareFees`, `refunds`, `netTickets`) and reported separately under `sponsorRevenue` / `sponsorsPaid` so sponsorship payments are never double-counted as ticket sales.

- **How luncheons are counted:** the luncheon, attendance and no-show totals cover luncheons already held; money totals include tickets sold so far for upcoming ones. A luncheon where check-in was never used shows no no-show rate. Paid sponsors with no matching luncheon are added to the year's total and listed as *Sponsors not tied to a luncheon* in the CSV and on `FY Summary`.
- **If Square or the Luncheon Registration or Sponsors List Sheet cannot be read,** the tab shows an error and `FY Summary` is left as it was, rather than showing zeros.
- **Worker deploys:** Cloudflare (Workers Builds) deploys the Worker automatically on every push to `main`, usually within two minutes, using the variables in `worker/wrangler.toml`. `npx wrangler deploy` in `worker/` is only needed if that build fails.

### Exports & printable Annual / PACE report

- **Download CSV:** Exports the selected fiscal year's metrics via `GET /api/board/stats/export?fy=...`.
- **Print Annual / PACE Report:** Opens a print-ready HTML executive summary containing the KPI summary table, financial summary (gross tickets, Square fees, refunds, net tickets, sponsorships, total net, and `payoutsTotal` when available), program highlights (luncheons held, attendees, PDH hours, sponsors paid, average speaker score, listserv growth, active jobs), per-luncheon breakdown, and the *"Prepared for Nevada Chapter Board / Treasurer reconciliation / APWA PACE Award"* footer.

### Permissions & optional analytics config

| Name | Where it lives | What it configures |
|---|---|---|
| `SQUARE_TOKEN` (`PAYOUTS_READ`) | Cloudflare Worker secret | Must include **`PAYOUTS_READ`** scope for Treasurer payout reconciliation. `payoutsTotal` is shown on `/board/#stats` and in the printable report **only if `PAYOUTS_READ` is granted**; if omitted, payout reconciliation degrades gracefully without blocking other stats |
| `GOATCOUNTER_API_TOKEN` | Cloudflare Worker secret (`wrangler secret put GOATCOUNTER_API_TOKEN`) | Optional read-only GoatCounter API token used to fetch fiscal-year page views (`gcViews`). When unset, the Page Views KPI tile is hidden |
| `GOATCOUNTER_SITE` | Cloudflare Worker (`wrangler.toml` / Worker vars) | Optional GoatCounter site code (for example `apwann-chair`) paired with `GOATCOUNTER_API_TOKEN` |
