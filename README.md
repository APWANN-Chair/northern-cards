# APWA Northern Branch Digital Business Cards

A digital business card for each Northern Branch officer (APWA Nevada Chapter, 2026-2027). Cards work on iPhone and Android.

## What is in the package

- **Card web page:** the cards as one web page, with a tab for each officer, hosted on Cloudflare. Officers open it on their phone and add it to the home screen. The source file is `index.html`.
- **Card images (PNG):** one per officer, named `APWA_Card_First_Last.png`. These are a backup for anyone who cannot open the link.

**Card web address:** https://apwann.org/

## What each card has

- Your name, title, company, and address.
- Call and Email buttons, each with a Copy button. If a button does nothing on your device, use Copy.
- **Save contact** button: adds the officer to the contacts of the phone showing the card (for people who were sent the link).
- **Save contact** QR code: the other person scans it with their phone camera and taps Add Contact.
- **Join the listserv** QR code: scanning it opens the sign-up page, https://apwann.org/join/, where people join or leave the Northern Nevada Branch listserv (the APWA Members Google Sheet). See **Listserv sign-up** below.
- **Sponsor a luncheon** QR code: scanning it opens the sponsor page, https://apwann.org/sponsor/, a short form whose inquiries land on the Sponsors List Sheet and in the sponsor contact's inbox (see **Sponsors** below). The image is `Sponsor_QR_NorthernBranch.png`.

## Put your card on your phone's home screen

1. Open your personal address in your phone's browser. It is the card address plus your name, for example `https://apwann.org/#kelly-dustin`.
2. **iPhone (Safari):** tap Share, then Add to Home Screen, then Add.
3. **Android (Chrome):** tap the three-dot menu, then Add to Home screen, then Add.
4. Tap the new icon any time to pull up your card. Turn the screen brightness up when someone scans it.

If the icon opens the first officer's card instead of yours, tap your name at the top.

Names to add: `#randall-rice`, `#kelly-dustin`, `#rachel-cave`, `#mike-wilhelm`, `#frankie-vigil`, `#michon-reede`, `#tanner-richardson`, `#launie-mcroberts`.

## Using the QR codes

- The card shows one code at a time, starting with **Save contact**. Swipe the code left or right, or tap **Contact**, **Listserv**, or **Sponsor** under it, to switch codes.

- Hold the phone camera 6 to 12 inches from the code, in good light.
- To share your contact, let the other person scan the **Save contact** code.
- On a slide, make a QR code at least 2 inches wide so it scans from across a room.
- If a scan does not work, move closer or turn up the screen brightness.

## Good to know

- Contact details come from nevada.apwa.org. Frankie Vigil's card shows only an email because no phone or address is listed.
- The Join the listserv code opens the sign-up page, which never moves, so the code does not change when the chair changes. To remake the image (only if the design should change): `cd build && node make-listserv-qr.mjs`. Cards printed before December 2026 still have the older code that opens an email to the chair; those requests are added by hand (see below).
- Phone-based business card apps such as Blinq and HiHello are an alternative if officers want Apple Wallet or Google Wallet cards. They do not include the listserv QR code.

## Next branch event

Below the card is a box with the next branch event, with a countdown ("In 8 days", "Tomorrow", "Happening now") from the Square Online site (https://apwa-northern-nevada.square.site), with **Register** and **Add to calendar** buttons. It updates by itself every hour. When an event is over, the box moves on to the next one, and it hides when nothing is scheduled. To add an event, create it in Square Online as usual.

## Register QR code

Under the event box is a green **Register for the next luncheon** QR code. The same image is `Register_QR_NorthernBranch.png`, which can go on slides, flyers, or table tents. It opens https://apwann.org/register/, and that page forwards to the registration page of the next upcoming event on Square Online. The hourly rebuild keeps it pointing at the right event, so the QR code never needs to change or be reprinted. Scans are counted in GoatCounter as `event/register-qr`.

To recreate the image (only if the design should change): `cd build && node make-register-qr.mjs`.

## Luncheon table tents

For every upcoming event, a printable table tent is made automatically at https://apwann.org/table-tents/. Each one is a single letter page that folds in half along the dashed line, with the event name, date, and place on both sides, plus four QR codes: **Register for next month** (green), **Join the listserv** (navy), **Sponsor a luncheon** (red) and **How was lunch?** (teal, the feedback page). Confirmed and paid sponsors of that luncheon are listed along the bottom as "Thank you to our sponsors" (from the Sponsors List Sheet). Print at actual size. New tents appear within about an hour of adding an event in Square Online, and past ones are removed. Every QR code is checked before a tent is published.

The green code skips any event that has already started. So at a luncheon, scanning it opens registration for the following one.

## Attendees tab (board only)

The **Attendees** tab is on the board page (https://apwann.org/board/#attendees; see Board page below). It used to be the last tab on the cards: old links and home-screen icons for the cards' `#attendees` forward to it, and phones keep their ticks and unsent ticks. It lists everyone registered for each upcoming event on Square Online, one row per paid seat: name, ticket type, dietary restrictions, when it was paid, who paid, and the buyer's email. When one person pays for several, each seat has its own Reg # and check-in box; a seat with no name given shows as "Guest 1 of (buyer)". It has search, filters (event, ticket type, dietary needs only, not checked in only), a headcount by ticket type, check-in tick boxes, and a CSV download.

- It opens only after the board sign-in (Cloudflare Access; the officers' emails are in `officers.yml`). **Sign out** clears the saved copy from that phone.
- **Offline:** once a phone has opened the board page or the cards with a signal, the page and the last copy of the list open with no signal, and ticks wait to send (the cards' service worker covers the whole site).
- The list refreshes from Square through the Cloudflare Worker, as people register and every hour. It is **never published or saved in this repository**; the Worker gives it only to signed-in officers. A copy more than 14 days old is deleted from the phone the next time the board is opened.
- **Walk-ins:** **Add a walk-in** above the list takes a name and email, checks them in, and works with no signal. They are kept in the Sheet's **Attendees** tab with the ticket **Walk-in** and an ID starting `WALK-`, go on the PDH Certs list like everyone else, and count as registered in the statistics. Untick one added by mistake: only people checked in get a certificate. Someone who pays through Square appears by themselves, so do not add them here too.
- **Shared check-in:** ticks are shared between phones through the chapter's check-in Google Sheet, refreshed every 6 seconds, with who and when. Ticks made with no signal are sent once the phone reconnects. The Worker also keeps the full list in the Sheet's **Attendees** tab, with past events (see PDH certificates below).
- The `ATTENDEES_PASSPHRASE` GitHub secret and script property are left over from before the sign-in. The passphrase opens only the sponsor list, for the table tents (`build/sponsors.mjs`); everything else in the check-in web app needs the Worker's own key. Use a long, random one; nobody has to type it.

## Board page (Sponsors, Feedback and Attendees)

Board members open https://apwann.org/board/ on their phone (add it to the home screen, like a card). It asks for the board sign-in (Cloudflare Access; the officers' emails are in `officers.yml`). **Sign out** ends it on that phone.

- **Sponsors:** every inquiry from the sponsor form, grouped by luncheon, with call and email links. Change a sponsor's **Status** (Inquiry, Confirmed, Paid, Thanked, Declined) from the dropdown; it is saved to the **Sponsors List** Sheet at once. The Sheet stays the record.
- **Feedback:** for each luncheon, the number of responses, the average overall and speaker/topic ratings, the comments and the topics people want. If someone left a name or email, it shows with their comment, and **Reply** saves a draft in the chapter Gmail, quoting what they wrote, and opens it (on a phone, it opens your mail app). Someone who left an email is listed even without a comment. Names and emails show only behind the board sign-in, and are not kept on the phone.
- **Attendees:** the attendee list and luncheon check-in (see Attendees tab above). The last copy opens with no signal.
- **Privacy:** nothing is stored in the repository or on the public site. The page asks the Cloudflare Worker, which answers only signed-in officers. The check-in web app (`checkin.gs`) refuses requests without the Worker's own key.

## Board meeting agendas

On the board page's **Agenda** tab, pick the meeting date (the first Thursday is filled in) and press **Make agenda**. It copies the last agenda in the chapter's agendas folder, so the logos, tables, numbering and notes all come along, then changes what belongs to the new meeting. Agendas are Google Docs named like `2027-01-07 APWA NN Agenda`; Word files in the folder are left alone. To get a Word copy, use **File > Download > Microsoft Word** in the document.

- **Changed for the new meeting:** the month in the page headers, the meeting date, time and place, the date of the minutes, the next meeting date, the **Save the Date!** list (past events drop off, the next two luncheons are added), the two **Next membership event** lines, and the date in front of each **Monthly duties** item. Attendance marks are cleared. Anything it could not work out is listed on the page to check.
- **Left for a person:** action items and reports come over exactly as they were. Go through them before sharing.
- **Speaker and sponsorship lists:** speakers marked **Scheduled** and sponsors marked **Confirmed**, **Paid** or **Thanked** fill in by month, replacing something different typed there. A sponsor who has only asked shows as "(inquiry)", and a Square listing's topic and speaker are used, only where the cell is blank. **Update luncheons** refreshes these lists and the lines that repeat them; the rest of the document is never touched. In July the lists move up a year and empty out.
- **Keep these words as they are**, because the script finds things by them: the tables' first rows (**Board Members**, **Save the Date!**, **SPEAKER LIST**, **SPONSORSHIP LIST**), **Next membership event**, **Inquiries with no month yet**, **Monthly duties**, **Next Board Meeting**, and the first few words of each duty.
- **Due dates** come from the meeting and luncheon dates and move off weekends and federal holidays. The rules are in `worker/src/agenda.js` (`dutyDates`); the document is changed by `build/agenda.gs`, in the **APWA Check-In** project as **`Agenda`** (the automatic deploy puts it there). A new duty typed in the agenda needs a rule there, or its date must be changed by hand.
- **Board meeting calendar:** **Subscribe to Calendar**, at the end of the board's tabs, adds the board meetings to an officer's own calendar: every first Thursday, holidays included. An iPhone or Mac subscribes at once, a Windows computer offers Google and Outlook, and an Android phone, whose apps cannot subscribe from a link, gets a file with the coming year's meetings. **Board calendar: time, place and next date** on the Agenda tab sets the time and place of every meeting, and moves the next one. A calendar app cannot sign in, so each officer has a private address, worked out from their sign-in address in `officers.yml` and `PDH_TOKEN_SECRET`; it stops working when they leave that list. If that key is ever changed, everyone subscribes again. The place is kept in Cloudflare, never in this public repository (`worker/src/board-calendar.js`).
- **New fiscal year's folder:** set the script property `AGENDAS_FOLDER_ID` in APWA Check-In to the new Drive folder's ID (the last part of its link). Without it, agendas keep going to the FY26-27 folder.

## Archiving past events

In the Luncheon Registration Sheet, **APWA PDH > Archive a past event...** moves one event's rows from the **Attendees**, **Check-ins** and **Certificates** tabs into its own Google Sheet, named by date (for example `2026-12-17 December Luncheon`), in a **Luncheon Archive** folder next to the Sheet. Rows are removed only after the copy is checked. An event can be archived from two days after it was held; archive it after its certificates are made. Running it again for the same event adds to the same Sheet. To find someone, search Drive for their name or email.

## Google Apps Script: which file goes where

Two Apps Script projects belong to the chapter account (**APWANN.Chair@gmail.com**). Both are listed under **My Projects** at [script.google.com](https://script.google.com/home). They hold these files from this repository:

| Project in My Projects | Attached to | Gets this file (open the Raw link, Ctrl+A, Ctrl+C) | Its code starts with | After pasting |
| --- | --- | --- | --- | --- |
| **APWA Check-In** | nothing (standalone, deployed as the check-in web app) | `build/checkin.gs`: [Raw](https://raw.githubusercontent.com/APWANN-Chair/northern-cards/main/build/checkin.gs), in `CheckIn.gs`. It also holds a second file, `Certificates`: a copy of `build/certificates.gs`, for the board page's Certificates tab, and a third, `Agenda`: `build/agenda.gs`, for its Agenda tab | `// APWA Northern Branch - shared check-in for the cards app` | Save, pick **setup** and click **Run**, then **Deploy > Manage deployments >** pencil **> Version: New version > Deploy** |
| **PDH Certificate** | the **Luncheon Registration** Sheet (the check-in Sheet) | `build/certificates.gs`: [Raw](https://raw.githubusercontent.com/APWANN-Chair/northern-cards/main/build/certificates.gs) | `// APWA Northern Branch - PDH certificates of attendance` | Save, then reload the Luncheon Registration Sheet (the **APWA PDH** menu is still there) |

**When a file changes in this repository, update only that project:**
1. Open [script.google.com](https://script.google.com/home), signed in as the chapter account only (a private window avoids mixing up Google accounts).
2. Open the project from the table, then the file in the left list (`CheckIn.gs` for APWA Check-In, `Code.gs` for PDH Certificate).
3. Check that its first line matches the "Its code starts with" column. If it doesn't, stop: you are in the wrong project.
4. Click in the code, press **Ctrl+A**, then paste the Raw copy over it with **Ctrl+V**, and save with **Ctrl+S**.
5. Do the "After pasting" step from the table. Only APWA Check-In needs a new deployment. Skipping that step leaves the old version running.

Order: when a change touches both the website and `checkin.gs`, let the website build finish first (Actions > Build cards), then update APWA Check-In.

## Listserv sign-up

The **Join the listserv** QR code and https://apwann.org/join/ let people join or leave the listserv themselves. The list is the **APWA Members** Google Sheet (owned by APWANN.Chair, in the chapter's Drive), and the sign-up page edits it directly.

- **Join:** people enter name, email and (optionally) organization. They get an email from APWANN.Chair@gmail.com with a link, and only when they click it (within 7 days) is a row added to the **Members** tab (Name, E-mail Address). So no one can sign up someone else. An address already on Members gets the same "Check your email" answer on the page (so the page never reveals who is on the list), and an email saying it is already on the list; nothing is added.
- **Leave:** the same page has **Leave the listserv**. They enter their address and confirm by the emailed link; then their row is deleted from **Members**. The page gives the same answer whether or not an address is on the list.
- **Sign-ups tab** (in the APWA Members Sheet): a log of every request, with Pending / Done / Expired / Replaced / Already (a join for an address already on Members), the times, and the organization people gave. Pending rows hold the confirmation links; leave the tab in place.
- **Sending to the list:** **Paste List** A2 holds every address for a Bcc line, as before. The board's Email tab reads **Members** by itself.
- **Adding or removing people by hand** (an email request, an old printed card): add or delete a row on **Members**, as before.
- **Limits:** one join email and one leave email per address every 10 minutes, and at most 80 sign-up emails a day (Gmail allows a script 100 a day). A hidden form field and a minimum time to fill the form quietly drop most bots, and the optional [spam check](#spam-check-cloudflare-turnstile) stops the rest. If Gmail refuses an email, the page asks the person to try again and the row on Sign-ups says **Email failed**.
- **How it works:** the page posts to the check-in web app (`build/checkin.gs`, the **APWA Check-In** project's `CheckIn.gs`), which opens the APWA Members Sheet by its ID (`MEMBERS_SHEET_ID` at the top of the listserv section). If the Sheet is ever replaced, change that ID and redeploy. The join page is made by `build/build.mjs` from `build/join.html`. Page visits, sent links and confirmations are counted in GoatCounter under `listserv/`.

**Install (once), and after updating checkin.gs:** paste the new `build/checkin.gs` into `CheckIn.gs` in the **APWA Check-In** project and save (see [which file goes where](#google-apps-script-which-file-goes-where)). Pick **setup** in the function list and click **Run**: allow the permissions Google asks for (sending email as APWANN.Chair, and the APWA Members Sheet). The log should say "Listserv: the APWA Members Sheet is reachable." Then **Deploy > Manage deployments >** pencil **> Version: New version > Deploy**.

## Past luncheons and the calendar

https://apwann.org/luncheons/ lists every past luncheon with its topic, speaker and sponsors. The hourly build keeps the record in `luncheons.json`, so a luncheon stays after its Square listing is deleted or reused. Sponsors are the Confirmed, Paid and Thanked ones on the **Sponsors** tab, names only, added after the luncheon. The calendar people subscribe to also has the months not on Square yet, as "save the date" on the third Thursday, skipping `no_luncheon_months` in `officers.yml`; the real luncheon takes over when it is listed. To add an older luncheon, or correct one no longer on Square, edit `luncheons.json` on GitHub (copy an entry; any unused `id`).

**Slides:** put the file (PowerPoint or PDF) in the private **PowerPoints** folder in the chapter's Drive, with the luncheon's date first in its name: `2026-12-17 Animal Ark.pptx`. Within about 15 minutes it can be downloaded under that luncheon by anyone. To take it down, remove the date. Files without a date stay private. The folder is shared with the website's Google account (`SLIDES_FOLDER_ID` in `worker/wrangler.toml`, `worker/src/slides.js`).

People can subscribe to https://apwann.org/calendar.ics from that page or the home page; new luncheons then reach their calendar by themselves (Apple and Outlook check a few times a day, Google about once a day).

## Sponsors

The red **Sponsor a luncheon** QR code (cards and table tents) opens https://apwann.org/sponsor/. People give their name, company, email, phone (optional), the luncheon they are interested in, and a message.

- **Each inquiry** becomes a row on the **Sponsors** tab of the **Sponsors List** Google Sheet (Status **Inquiry**) and an email to the sponsor contact, who replies to the sponsor directly (Reply goes to the sponsor). The sponsor contact is the script property `SPONSOR_EMAIL` in the **APWA Check-In** project (Project Settings > Script properties); without it, Frankie Vigil's address is used. The Sponsors List Sheet is separate from Luncheon Registration so it can be shared with the sponsor contact (as an editor) without sharing registrations or feedback. Its ID is `SPONSORS_SHEET_ID` in `checkin.gs` and in `worker/wrangler.toml`; a test checks they match.
- **Corrections:** a second inquiry from the same address within 10 minutes updates the row for the same luncheon (while its Status is Inquiry) and adds a row for any other; the sponsor contact is told. If the email to the contact fails, the row's Notes say **Sponsor contact was not emailed**.
- **Months:** the form offers every luncheon month through `fiscal_year_end` in `officers.yml`, skipping `no_luncheon_months` (April, August, September), even before the event is on Square, and always at least the next 6 luncheons. A luncheon leaves the form once it is over. A sponsor can choose up to 2. Each month is its own row. Rows for a month without an event use the Event ID `m` + year + month (for example `m202705`); once the Square event for that month exists, table tents and the newsletter match those sponsors to it by themselves. Change `fiscal_year_end` each year.
- **Move Status along by hand:** Inquiry > Confirmed > Paid > Thanked (or Declined). On the board's Sponsors tab, set the Amount and pick the **Luncheon** to move a sponsor or place a blank inquiry; both save by themselves. (In the Sheet itself, change both Luncheon and **Event ID**.)
- **Table tents:** Confirmed, Paid and Thanked sponsors of a luncheon are printed on its tents within the hour (`build/sponsors.mjs` reads them with the board passphrase; only company names and links to uploaded logos are published, in `sponsors.json`).
- **Thank-you drafts are automatic:** at 9 AM the morning after a luncheon, the website saves a thank-you to each **Paid** sponsor of it (with an email address) in the chapter Gmail's **Drafts** and adds a note to the row. It ends with that account's own Gmail signature, like every draft the website makes. Review and send it, then set the sponsor to **Thanked**. One who pays later (up to 60 days after) gets a draft the next morning. To have the website send them and mark the rows Thanked by itself, set `SPONSOR_THANKS_MODE = "send"` in `worker/wrangler.toml`. The wording is on **PDH Settings** (Sponsor thank-you subject and message; `{{CONTACT_FIRST}}`, `{{COMPANY}}`, `{{LUNCHEON}}`, `{{SIGNER}}`, `{{SIGNER_TITLE}}`, `{{PROVIDER}}`). To skip one, set it to **Thanked** before then. **APWA PDH > Draft sponsor thank-you emails** still drafts one for every Paid sponsor, to thank early; it does not know about the automatic drafts, so use one or the other.
- **Delete a test or junk inquiry:** the **Delete** button on its card on the board. It shows for **Inquiry** and **Declined** sponsors without a Square invoice. The Sheet's File > Version history can bring a row back.
- **Email a sponsor:** on a computer, **Email** on a sponsor card saves a draft in the chapter Gmail (To, subject, "Hi first name," the logo upload link if a confirmed sponsor has not sent a logo, and the Gmail signature) and opens the mailbox at it. Clicking again opens the same draft until it is sent. Phones use their own mail app.
- **Logos:** the confirmation email has a link where the sponsor uploads a logo; the board then shows it by itself. The same link is on the card (**Copy logo link**) for 30 days from when the board is opened. If a sponsor emails the logo instead, click **Logo received**, which only changes the label, then **Upload logo** to add the file yourself.
- **Returning sponsors:** when a company is confirmed again, its newest logo is used by itself and the confirmation email says so. **Replace logo** on the card (or the link in that email) changes it. The company name has to match, apart from capitals, punctuation and endings like Inc. or LLC.
- **Where logos are kept:** in the website's own storage (Cloudflare KV `logo:`, and `logo-original:` for the file as supplied, up to 10 MB). Each upload is also copied to **Sponsors > Sponsor Logos** in the chapter's Drive with its date in the name: one an hour, at a quarter past. Older copies stay there.
- **Newsletter:** the last luncheon's Paid and Thanked sponsors are thanked in the monthly newsletter.
- **Limits:** one inquiry per address every 10 minutes and 30 sponsor emails a day; a hidden form field and a minimum fill time drop most bots, plus the optional [spam check](#spam-check-cloudflare-turnstile).

**Install, for sponsors and feedback (once, after updating checkin.gs):** signed in as the chapter account, create a blank Google Sheet named **Sponsors List** and share it with the sponsor contact as an editor (its ID, the long part of its link between `/d/` and `/edit`, goes in the three constants above). Then paste the new `build/checkin.gs` into `CheckIn.gs` in the **APWA Check-In** project, run **setup** (it creates the Sponsors tab in the Sponsors List Sheet, and the Feedback and Feedback summary tabs in Luncheon Registration), then **Deploy > Manage deployments >** pencil **> Version: New version > Deploy**. Paste the new `build/certificates.gs` into the **PDH Certificate** project (attached to Luncheon Registration) for the thank-you menu item and the feedback link.

## Feedback

The form starts with **What is your feedback about?**: a luncheon (the default), the branch board, the website, other events and activities, or something else. Everything except a luncheon asks only for a comment, with no ratings. It goes to the same **Feedback** tab with the subject in the Luncheon column, shows under its own heading on the board page, and is not counted in luncheon averages or Stats. To change the choices, edit `ABOUT` in `build/feedback.html` and `FB_TOPICS` in `build/checkin.gs` and `worker/src/constants.js` together.

For luncheons: The teal **How was lunch?** QR code on the table tents, and a line at the end of every PDH certificate email, open https://apwann.org/feedback/. It takes about a minute: overall rating (1-5, required), speaker and topic rating (1-5), comments, topics wanted next, and an optional name and email. The page picks the most recent luncheon (the luncheon day itself counts); the certificate email link picks that luncheon.

- Responses go to the **Feedback** tab of the Luncheon Registration Sheet. **Feedback summary** shows, for each luncheon, the number of responses and the average ratings, newest first.
- To leave the link out of certificate emails, set **Feedback link in email** to **No** on PDH Settings.
- At most 300 responses a day are accepted; a hidden form field and a minimum fill time drop most bots, plus the optional [spam check](#spam-check-cloudflare-turnstile).
- A response with an email address is also emailed to apwann.chair@gmail.com, with a copy to apwann.admin@gmail.com (at most 20 a day), since that person may want a reply. Anonymous responses send nothing.

## Spam check (Cloudflare Turnstile)

The join/leave, sponsor and feedback forms can use Cloudflare Turnstile, a free CAPTCHA. Most people never see it; a few get a single "verify you are human" box above the button. The emailed confirm and leave links have no check. It is off until both keys below are set, and the forms work as before without it.

**Turn it on (once), in this order:**

1. **Make the widget.** Go to [dash.cloudflare.com](https://dash.cloudflare.com) and sign up for a free account with the chapter email (APWANN.Chair@gmail.com). Open **Turnstile > Add widget**: name **APWA forms**, hostnames **apwann.org** and **apwann-chair.github.io**, widget mode **Managed**. Click **Create**. Cloudflare shows a **site key** and a **secret key**.
2. **Update the check-in script first.** Paste the current `build/checkin.gs` into the **APWA Check-In** project, run **setup**, and deploy a new version (see [which file goes where](#google-apps-script-which-file-goes-where)).
3. **Site key:** in `officers.yml`, set `turnstile_sitekey: "..."` to the site key and commit. The site key is public and safe to commit. Wait for the **Build cards** run to finish (Actions tab); the pages then show the check.
4. **Secret key:** in the **APWA Check-In** project, open **Project Settings > Script properties > Add script property**: name `TURNSTILE_SECRET`, value the secret key, then **Save**. The secret key goes **only** there, never in this repository or anywhere public. It takes effect at once (no redeploy).

Doing it in this order means no form ever needs a check the page cannot give. If Cloudflare is down, the forms still go through (the hidden field and fill-time checks still apply). If someone sees "The spam check has not finished yet", they wait a moment and press the button again.

**Turn it off:** delete the `TURNSTILE_SECRET` script property (the server stops asking at once). To remove the box from the pages too, set `turnstile_sitekey: ""` in `officers.yml`. If the secret key is ever changed in Cloudflare (the widget's settings), only the script property needs the new value.

## Monthly newsletter

Build it on the board page: [apwann.org/board/#email](https://apwann.org/board/#email), **Monthly Newsletter**. Type the chair's note, click **Preview Email**, then **Send Test to Myself** if you like, then **Save Draft in Chapter Gmail**. Open Gmail > Drafts, read it, and click **Send**. The board never sends it to the list by itself.

It contains the chair's note; the **next luncheon** with the talk, the speaker's bio and a **Register** button; **Branch news and photos** (up to 4 photos with captions) and **Young Professionals** activities (**What happened** and **Coming up**), when those optional boxes on the form are filled in; **job openings** added since the last newsletter; **thanks to the last luncheon's sponsors**; the chapter's Gmail signature; and a link to leave the listserv.

**Fancy text:** the **Color** button above each message box colors the selected words, in one color or letter by letter, or highlights them. **Button** makes a link that looks like a button. **Icons** has the chapter's picks (`build/icons.json`) and every other standard emoji, by kind or by search. **GIFs** has the chapter's own animated pictures (`build/make-gifs.mjs`) and 589 moving icons. Both go where the cursor is. Any other GIF or picture can be pasted or dragged into the message; it goes with the photos, and a GIF over 1.5 MB is made smaller (Chrome or Edge). The moving icons are Google's Noto Animated Emoji (CC BY 4.0), made smaller by `build/make-emoji.mjs`, which also makes the emoji list; both are in `assets/emoji/`. Country flags are left out because Windows shows them as letters. **Fancy headline** opens a maker for animated words at the top of the email: 10 motions, looks, stickers, sparkles, chapter colors and presets. It is TeamStatusBar's Rainbow Text page, kept here as `build/fancy.html`. The picture plays for about five seconds and rests on the full words; a mail app that doesn't animate shows the full words standing still. All of it works in newsletters and announcements.

**Signature and pictures** are kept on the board: open **Signature and pictures** on the Email tab to change the signature lines, the headshot and the handwritten signature, then save. Large pictures are made smaller. Announcements use the same signature lines. A handwritten signature sent to the whole list can be copied by anyone who receives it.

**Sponsor logos** are uploaded on the **Sponsors** tab (**Upload logo**), or by the sponsor with their link.

Until the first save, the signature comes from the chapter Gmail and the pictures from the **Newsletter Images** Drive folder (found through the **Images folder** row on the **Newsletter** tab of the APWA Members Sheet). After it, that folder is only checked for the logo of a sponsor nobody uploaded, in its **Sponsor Logos** folder.

Gmail lets a regular account email about 500 recipients a day; the page warns from 450.

The Sheet's own newsletter script is gone (its code is in the git history of `build/newsletter.gs`). Keep the Sheet's **Newsletter** tab: the board page reads the pictures folder link there.

## PDH certificates

After a luncheon, the chapter's check-in Google Sheet (**Luncheon Registration**) makes a certificate of attendance (professional development hours, PDH) for **each person ticked as checked in** on the Attendees tab, and saves each one as a Gmail draft with the PDF attached. Nothing is sent until you open Gmail and press Send.

**Install (once).** Do these in order, signed in to Google as the chapter account (the account that owns the check-in Sheet). Copy each file from GitHub: open it in this repository, click **Raw**, select all, copy.

The two scripts live in **different places**, and that matters:

| File | Where it goes | Why |
| --- | --- | --- |
| `checkin.gs` | the **APWA Check-In** project at [script.google.com](https://script.google.com/home), in its file **`CheckIn.gs`** (a standalone project, deployed as the check-in web app) | the phones talk to its web app address |
| `certificates.gs` | the **PDH Certificate** project, which is attached to the **Luncheon Registration** Sheet (open it from My Projects, or from the Sheet with **Extensions > Apps Script**) | only a script attached to the Sheet can add the **APWA PDH** menu and pop-ups |
| `certificates.gs`, a second copy | the **APWA Check-In** project, in a file named **`Certificates`** next to `CheckIn.gs` | the board page's **PDH Certs** tab uses it through the web app. The automatic deploy puts it there |

1. **Update `checkin.gs`** (keeps past luncheons' attendee emails in the Sheet). At script.google.com, open the **APWA Check-In** project, replace everything in its **`CheckIn.gs`** file with [build/checkin.gs](build/checkin.gs), and save. Then **Deploy > Manage deployments >** pencil **> Version: New version > Deploy**. The web app address stays the same, so `checkin_url` in `officers.yml` and the phones keep working.
2. **Add `certificates.gs` to the Sheet.** At script.google.com, open the **PDH Certificate** project (or open the Luncheon Registration Sheet, then **Extensions > Apps Script**: the same project; not APWA Check-In). Replace everything in `Code.gs` with all of [build/certificates.gs](build/certificates.gs) and save. Reload the Sheet. An **APWA PDH** menu appears next to Help. No menu? In that editor pick **onOpen** in the function list and click **Run**: an error saying `getUi()` can't be called means the code is in the wrong project. If you use several Google accounts at once, work in a private window signed in only as the chapter account.
   **Gmail signature (once):** in that same Apps Script editor, click **+** next to **Services**, choose **Gmail API**, click **Add**, and save. The drafts then end with the default Gmail signature of the account making them (Gmail itself only adds it in its own compose window). Without it, drafts are still made and the pop-up says how to turn it on. If the email message on the PDH Settings tab also ends with a sign-off, remove one of the two.
3. **APWA PDH > Set up certificates.** Google asks once for access to Drive, Docs, Gmail and outside web requests. If it says "Google hasn't verified this app", choose **Advanced**, then **Go to** the project. Gmail is only used to save drafts; the script never sends mail. This creates:
   - a **PDH Settings** tab: signer, signer title, provider name, default location, default PDH hours, reply-to, email subject and message, plus links to the template and folder. Edit the values in column B any time.
   - a **Certificates** tab: the permanent record of every certificate issued (number, person, event, hours, PDF link, date).
   - a Drive folder **APWA PDH Certificates**, made next to the Sheet (in **Square Check-In List**), with the certificate design, a Google Doc you can restyle (fonts, colors, signature image, layout). Keep the `{{...}}` placeholders: `{{NAME}}`, `{{TOPIC}}`, `{{PRESENTED_BY}}`, `{{EVENT}}`, `{{DATE}}`, `{{LOCATION}}`, `{{PDH}}`, `{{SIGNER}}`, `{{SIGNER_TITLE}}`, `{{PROVIDER}}`, `{{CERT_ID}}`, `{{ISSUED}}`. The email text can use the same ones, plus `{{FIRST}}` (first name).
4. **Signature (optional).** Upload a signature image named `signature.png` into the **APWA PDH Certificates** Drive folder (transparent background works best). Then **APWA PDH > Rebuild certificate template**: it sits right on the signature line. The image stays in the chapter's Drive; never commit it to this repository, which is public. Without one, the line is left blank to sign by hand.
5. **APWA PDH > Preview a sample certificate**, open the PDF and check it fits on one page. If it spills onto a second page, tighten the template.

The design is letter landscape inside a navy, teal and orange border (`assets/certificate-border.png`, fetched from the card site when the template is built). **Rebuild certificate template** makes a fresh template with the current design from `certificates.gs` (for example after pasting a newer copy, or after changing the signature). The old template is kept in the folder, renamed "(old ...)". Certificates already made do not change.

When `checkin.gs` or `certificates.gs` changes in this repository later, paste the new copy the same way (and redeploy `checkin.gs` as a new version).

**Square event descriptions.** The certificate details come from each event's description on Square Online. Use these lines (bold or not):

```
Topic: Critical Infrastructure in the Face of Water Scarcity
Speaker: Doa Ross, PE              (or: About: Doa Ross, PE - Deputy General Manager; several About lines are joined)
PDH: 1.5                           (optional; otherwise the PDH Settings default is used)
```

"TBD" counts as blank. The cards build reads these every hour into [event-details.json](https://apwann.org/event-details.json), past events included, so a change on Square reaches the Sheet within about an hour.

**After each luncheon, on the board page** (https://apwann.org/board/#certificates):

1. At the luncheon, check people in on the **Attendees** tab as usual. Only people ticked as checked in are listed.
2. On the **PDH Certs** tab, pick the luncheon and check the topic, speaker, PDH hours, date and place, which are filled in from Square. Press **List ... people checked in**.
3. Look at **Check these first**: people with no email, and extra attendees on someone else's registration. PDH hours can be 0 when a talk does not qualify. **Looks right** approves one, **All ... look right** approves the group. **Edit** changes one person's name, email, topic or hours; **Leave out** gives them no certificate (**Put back** undoes it). Walk-ins and the presenter are added at the bottom, and so is anyone who was missed, even weeks later: add them and press **Make 1 certificate**; finished ones are left alone. Archived luncheons are in the same list: press **Reopen this luncheon** first. It can be archived again later from the Sheet.
4. Press **Make certificates** and keep the page open. They are made three at a time, with a progress bar. Each is a PDF in Drive and a draft in the chapter Gmail; someone without a usable email gets the PDF only. If it stops, press it again: finished ones are not repeated.
5. **Open Gmail drafts**, look them over, and send.

**Make again** on a finished one lets you correct it and make it again with the same number; delete the earlier draft. The tab works on the same **Certificates** tab of the Sheet as the menu below, so either one can finish what the other started; do not run both at the same moment. It needs **Set up certificates** (install step 3) once, and one approval in the **APWA Check-In** project: open it at script.google.com, pick **setup**, click **Run**, and allow access to Google Docs. The log should say "Certificates: ready for the board page."

**The same from the Sheet (backup):**

0. At the luncheon, check people in on the board page's **Attendees** tab as usual. Only people ticked as checked in get certificates.
1. **APWA PDH > Make certificates + Gmail drafts.** That is usually all. Make adds any event from the last 45 days that has people checked in and is not on the Certificates tab yet, using the topic, speaker, date and place from Square and the default PDH hours, and its confirmation lists what it will add. An event already on the tab is never added again, so people you delete there stay deleted. An event with no `Topic:` on Square is not added; the pop-up says to use Prepare for it.
2. **APWA PDH > Prepare certificates for an event...** is for when you want to check or change things first: a different topic or PDH hours, an older event, or reviewing names and emails before any draft is made. Pick the event, adjust, press **Add to Certificates tab**, review the **Certificates** tab (rows with a **Note** need a look: no email found, or an additional attendee on someone else's registration; add walk-ins as new rows; delete anyone who should not get one), then run Make. Running Prepare again also fills in emails found since.
3. **What Make does:** it first rechecks Square Online and fills any blank Topic or Speaker on rows not yet issued, so a speaker added on the day of the luncheon still makes it onto the certificates (it never overwrites what you typed). Square changes reach the Sheet within about an hour, the next hourly cards build. Each row gets a certificate number (`NN-20261217-001`), a PDF in the event's Drive folder, and a Gmail draft. Rows without a valid email get the PDF only. Open **Gmail > Drafts**, review, and send.

Good to know:

- **Where emails come from:** the hourly update looks, in order, for an "Email" question on the Square event form, the order's recipient, the Square customer, then the buyer email on the payment. Running **Prepare** again for the same event fills in any blank emails found since, on rows not yet issued (typed emails are kept). When one person registers others, an "Attendee email" question on the Square event form gives each attendee their own address.
- Finished rows (any **Status**, including **Skipped**, which is what **Leave out** on the board page writes) are never redone. To redo one, delete its Gmail draft and clear its Status cell, then run Make again.
- A big event may stop at the 6-minute Apps Script limit; choose Make again and it carries on where it stopped.
- The **APWA PDH Certificates** folder can be moved or renamed in Drive at any time: the script finds it by the link on the PDH Settings tab.
- **Make certificates only (no email)** makes the PDFs without drafts, for example to print them.
- People who registered for an event that dropped off the Attendees tab before the newer `checkin.gs` was installed still appear (from the Check-ins tab) but without an email. Type it into the Certificates tab.
- The certificates are records of attendance from the branch. Each attendee is responsible for reporting their hours to their licensing board.
- **Handing over to the next chair:** see [HANDOFF.md](HANDOFF.md) for the full list of accounts, secrets and each-term changes. In short: the Sheet, its Apps Script, the Drive folder and the Gmail drafts all belong to the chapter Google account, not a personal one. Share access to that account (or transfer ownership of the Sheet and the folder) along with the GitHub account.
- Tests: `cd build && node --test` runs `build/tests` offline against fake Google services. The Build cards workflow runs them on every build.

## Works without signal

After a card has been opened once, it opens again with no internet connection (for example in a basement meeting room). If someone opens the page with no personal link, it shows the last card they viewed.

## View counts

Card views are counted with GoatCounter, without cookies or tracking of individuals. See the counts at https://apwann-chair.goatcounter.com. Each card shows up as `card/first-last`, and taps on Register and Add to calendar show up as `event/register` and `event/calendar`. These count visits to the web page. Scanning a QR code goes straight to the phone's contacts or email, so scans are not counted.

## Updating the cards

All officer details are in **`officers.yml`**. To change a name, title, phone number, or email, or to add or remove an officer:

1. On github.com, open `officers.yml` in this repository and click the pencil icon (or edit it in GitHub Desktop).
2. Change the details and save (Commit changes).
3. In a few minutes the web page, each officer's Save contact QR code, and the backup card images rebuild by themselves. Every QR code is checked before anything is published. Progress shows under the **Actions** tab.

To show an officer's photo on their digital card and on their button on the home page, add a square picture (about 240 x 240, under 100 KB) to `assets/officers/`, named like `first-last.png`, and add `photo: "assets/officers/first-last.png"` to that officer. Leave the line out for no photo.

#### Officer headshots: the matching look

Status (December 27, 2026): the Branch Chair's photo is live. The other seven are being collected.

All photos should match `assets/officers/randall-rice.png`: background cut out, the person in a navy-ringed circle over a soft green background, the head rising above the ring (3D effect), a soft shadow, and transparent outside the circle.

1. **Ask each officer for** the original photo file (at least 800 x 800, not a screenshot) with the whole head, space above the hair, both shoulders to about mid-chest, and a plain background that contrasts with their hair. Tell them it will be public on the website.
2. **Cut out the background** and build the circle at the same size and head position as the chair's photo. Change only the background and crop, never the face. No cutout tool has been chosen yet: try one on the first photo, preferably one that runs on the computer so the photos aren't uploaded anywhere.
3. **Compare all the photos side by side** and have the chair approve them before publishing.
4. **Publish:** save each as `assets/officers/first-last.png` (240 x 240, under 100 KB) and add its `photo:` line in `officers.yml`. Officers without a photo keep a text-only button and card.

If something in `officers.yml` is wrong (for example a missing email), the rebuild stops and the Actions tab shows what to fix. The live cards don't change until it is fixed.

The address stays the same, so officers do not need to redo their home screen icons.

### How it works (for whoever maintains this)

- `build/build.mjs` reads `officers.yml` and the Square events, and writes `index.html`, `board/index.html`, `sw.js`, `events.json`, `events/*.ics` and `contacts/*.vcf` (plus the join, sponsor, register and feedback pages). Don't edit those generated files directly; edit `build/template.html` (cards) or the files in `build/board/` (board page: `page.html` and one script per tab, joined by `build/board-page.mjs`) instead.
- `build/render.mjs` screenshots `build/card-image.html` for each officer into `APWA_Card_*.png` and checks every QR code.
- `.github/workflows/build-cards.yml` runs on every push and every hour, then publishes the site (GitHub Pages is set to deploy from Actions). GitHub pauses scheduled runs after 60 days with no activity in the repository. If the event box stops updating, open Actions → Build cards → Enable workflow.
- To run locally: `cd build && npm ci && node build.mjs && node render.mjs` (set `CHROME_PATH` to a Chrome or Edge executable).
