## The staff PIN test no longer fails on a random audit id (11 December 2026)

`server/tests/pin.test.ts` checked that the audit row for ignored staff
PINs does not contain the PIN "4821". It stringified the whole row,
including its random UUID, so a UUID holding "4821" failed the test with
no PIN anywhere (seen on #906). The check now covers every field of the
row except its id. No product change.

## The sign-in design preview also checks the process, not only the Host (#809, 12 December 2026)

Before, `/design-preview/signin` was gated by the request's Host header
alone: the staging service host or localhost. A live process that was sent
one of those Hosts would have served the page.

- `signInPreviewProcessAllowed` in `server/src/routes/signin-preview.ts`
  reads the process's own settings. Staging (STAGING exactly "1" on a
  staging hostname) and a local run (not on Render) may serve the page.
  Live, and anything else on Render, gets the same 404 as an unknown host.
- No new setting. Staging already sets STAGING to "1" for its sign-in
  role buttons, which use the same hostname check.
- Tests: the gate on its own for each kind of process, and the three
  preview routes 404 for the staging and localhost Hosts when the process
  looks like live. Checked: without the new check, that test fails.
- Needed before any live promote of #807. Nothing else changes.

## A resent Didit result writes one refusal, not one per resend (#824 P3-7, 12 December 2026)

When a signed Didit result is refused (the shop is not a test shop, the runtime is locked, or the reference does not match), the refusal goes in the audit trail as `idv.didit_webhook_refused`. Someone holding one genuine signed body could resend it with a fresh `X-Timestamp`, and every resend added another audit row. Now each refusal is written once per Didit event and reason: the row's detail carries the event id (`didit:<session>:<status>`, no personal data) and a second copy is skipped (`server/src/idv/didit-webhook.ts`, `writeRefusalOnce`, with a transaction lock so copies arriving together don't both write). Nothing changes for a result that is applied, no table or column was added, and no stored row is changed. P3-1 (the timestamp outside the signature) is still open.

## Ledger export and the client card count the desk's day (12 December 2026)

Two places took "today" from the UTC clock. After 7 pm in Toronto the
ledger export's "This month" and "This year" picked the next UTC day, so
on the last evening of a month it found nothing, and the file name
carried tomorrow's date. The client card in New transaction started its
30-day deal window from the UTC day too.

- `os-src/cdos-settings.jsx` takes the export's today and file date
  from `deskDay` in the branch's zone.
- `os-src/cdos-txmodal.jsx` starts the client card's window the same
  way, as the Ledger already does.
- `tests/desk-time.test.mjs` drops both baselines.

## Day counts on the desk ignore the browser's zone (12 December 2026)

Three screens counted days in the browser's own time zone. On a laptop set
to Jerusalem (UTC+2), Cash a cheque showed "At risk until" a day early, and
a custom date range in Reports asked the book for a window starting at
Jerusalem midnight instead of the branch's. Search's "yesterday" could slip
a day across a daylight-saving change.

- `midnightInZone` and `shiftCivilDay` in `os-src/cdos-base.jsx` are now on
  `window.CDOS`. Cheques and Search shift days with `shiftCivilDay`; the
  Reports custom window starts and ends at midnight in the branch's zone.
- `tests/desk-time.test.mjs` drops the Cheques and Search baseline entries.

No migration. The server still sets the stored hold date; this is the
preview and the query window only.

## Fix ID no longer closes a client's file on the first click (#835, 12 December 2026)

In a client's file, Fix ID opens the Record the ID sheet. A click anywhere
in that sheet, such as on the ID number field, closed the sheet and the
whole file. The sheet is drawn on top of the page, but React still passes
its clicks up to the file's backdrop, which closes the file on a click.
The sheet now sits inside the file's panel, which stops clicks, so typing
an ID works. Nothing else on the screen changed.
`server/tests/fix-id-sheet-inside-file.test.ts` checks the sheet stays
inside the panel.

## The exchange form says why a deal can't be priced (#810, 12 December 2026)

Before, when the server refused to price a deal (most often because the
rate board was too old), the preview swallowed the refusal. The form sat
on Pending and Rate unavailable with no reason, and the button stayed
grey.

- `quoteRefusalLine` in `os-src/cdos-backend.js` turns the refusal into a
  sentence. A stale board reads "The published rates are too old to price
  a deal. A manager publishes new rates, then try again." A currency with
  no published rate has its own line. Anything else shows the server's
  own sentence.
- `os-src/cdos-txmodal.jsx` keeps that sentence, shows it in an alert line
  above the button, and stops showing Pending. The button stays off while
  the refusal stands, since pressing it would only be refused the same
  way. A new amount or currency asks again and clears the line.
- The wording is new desk copy; it should go past Design before live.
- Tests: `server/tests/stale-rate-reason.test.ts` (the sentences, and the
  form keeping the refusal), and a browser test in
  `tests/e2e/quote-truth.spec.ts` with the preview answering 422.
- Staging still needs a fresh board, or market sync on, for demos to
  price (part 3 of #810, not code).

## The deal pop-up reads the shop's day and asks before Cancel throws a deal away (12 December 2026)

Found walking staging as the owner.

- The ticket said Dec 12 at 8:13 pm on Dec 11 in Toronto. `wallClock()` in
  `os-src/cdos-base.jsx` took the day from the computer's clock, so any
  machine not set to the shop's zone was a day out after 7 pm. It now reads
  the day in the branch's zone (Toronto until the server says otherwise),
  and the ticket's header and footer read it when drawn, not at page load.
- At 17,500 CAD the checklist said "ID required over $10,000.00" while the
  side panel and the client file said ID from $3,000. The line now names
  the desk's ID floor ("from $3,000.00"), and the reporting line only when
  there is no floor.
- "a LCTR" reads "an LCTR".
- Cancel on a started deal now asks "Discard this deal?" on a desk too, as
  it already did on a phone. The X still puts the deal on hold.

## A deal number never repeats one already written (12 December 2026)

A deal number is the branch's day and six characters, and it has to be
unique across every shop. Two deals could draw the same six characters
on the same day, and the second post failed with a server error. The
simulated shop hit it on day 3. Once the platform posts a few thousand
deals in a day this becomes likely.

- `server/src/ledger/branch-day.ts` adds `mintTransactionRef`: it checks
  the name is free and draws again if it is taken. The format stays
  `CD-YYMMDD-xxxxxx`, and the id's own tail is still tried first.
- Every place that names a deal uses it: counter deals, cheques and
  obligations (`service.ts`, `cheques.ts`, `obligations.ts`).
- `server/tests/deal-ref-collision.test.ts` checks the free name, the
  redraw, a second clash and the stop after eight draws.
- No migration and no stored data change.

## Cash is valued at the published board when the desk's own rates have no row (12 December 2026)

Found walking staging as the owner: Rates › Cost & stock, the Vault and the
Dashboard showed no market value for EUR, GBP and USD, and said the branch
had never published a rate for them, while the Rates board quoted all three.

- `/api/ledger/position` (`server/src/ledger/reporting.ts`) valued foreign
  cash only from `ledger_rates`, which is filled when a desk is set up and
  copied to new tills. The board staff publish from Rates lives in
  `rate_boards`. A currency the shop put on its board afterwards was never
  in `ledger_rates`, so it could not be valued.
- The position now also reads the branch's latest published board, and
  uses a row's mid (home currency per unit) for a currency `ledger_rates`
  has no row for. A rate `ledger_rates` already has is kept, so no figure
  that was already shown moves. A row the board hides is not used. Still
  only when the home currency is the Canadian dollar, as before.
- Two new cases in `server/tests/ledger-reporting.postgres.test.ts`.
- Cost still shows as unknown where the cash came in with no recorded cost
  (the staging safe's EUR, GBP and USD). That is the honest answer and is
  not changed here.

Read only. No migration, no stored data changed.

## The till picker names who holds a till, not "you" for wherever this desk points (12 December 2026)

Found walking staging as the owner: the till drop-down said "Till 1 · you"
while the deal pop-up and the Cash drawer both said m.costa held Till 1
(an open session since Dec 9). The picker wrote "you" for whichever till
this desk was pointed at, whoever the ledger said was on it.

- `StationSwitcher` in `os-src/cdos-os.jsx` now says "you" only when the
  ledger's open session on that till is this person's, or nobody's. When it
  is someone else's, the line reads "Till 1 · m.costa on now, you are
  pointed here", so all three places name the same person.
- A session open for days is not flagged yet; that is in the till and vault
  rework draft for Sol's review.

## Small fixes from the staging walk: search, rates panel, ledger totals, Desk performance (12 December 2026)

Found walking staging as the owner. Same look; wording and data only.

- Search (Ctrl+K) found no deals until the Ledger had been opened, because
  it searched the rows this browser already had. Opening search now fetches
  the book once, the same call the Ledger makes (`os-src/cdos-os.jsx`).
- The currency panel in Rates said "1.5% above and below the market" while
  the board sold at 1.52% over, because the desk sells at mid / (1 - m). It
  now says "1.5% under the market when you buy, 1.52% over it when you
  sell". The "You sell at" tile's small line said "Buy at …" right beside
  the "You buy at" tile; it now says "Over market", or "You buy at …" when
  the middle tile shows what the cash cost (`os-src/cdos-rates.jsx`).
- Rates › Cost & stock: under a dot, "Cash at cost" said "What you paid for
  everything on hand". It now names the currencies with no recorded cost,
  and "At market" names those with no published rate
  (`os-src/cdos-rates-stock.jsx`).
- Ledger totals over deals in several currencies name the currency
  ("$1,443.30 CAD"), on the Pay-in volume card, the breakdown and the
  filter line (`os-src/cdos-ledger.jsx`).
- Dashboard › Desk performance printed the ledger's raw id
  ("tnt-yorkfx:m.costa"). It now shows the person from the staff list, as
  Reports does (`os-src/cdos-dashboard.jsx`).

Browser only. No migration.

## A frozen quote's lapse reads in the desk's clock (12 December 2026)

The New transaction pop-up said when a frozen quote lapses in the
browser's own zone and 24-hour form, with seconds. A laptop set to
Jerusalem showed a Toronto desk's quote lapsing seven hours later.

- `os-src/cdos-desk-time.js` adds `deskTimeSeconds`, the desk clock with
  seconds, for a clock as short as a quote's minute.
- `os-src/cdos-txmodal.jsx` shows the lapse with it, in the desk's 12h or
  24h setting and the branch's zone.
- `tests/desk-time.test.mjs` checks the new helper and drops the
  pop-up's baseline by one.

## A client's ID number shows its last 4 until someone opens it (12 December 2026)

Found walking staging as the owner: Omar Haddad's profile showed the whole
passport number in the Identification card, while the ID check card under
it said only the last 4 are shown.

- `IdNumber` in `os-src/cdos-clients.jsx` shows "•••• 0334" with a Show
  button, for the primary ID and every additional ID on the profile. Show
  puts "ID number viewed" on the desk's activity list, as opening the scan
  already does. Hide covers it again.
- The edit form and the KYC export still carry the whole number, because
  those are where staff type it and where the record is printed for a
  file. Health cards stay hidden as before.
- The number still lives unencrypted in the client's document row on the
  server (the ID check keeps its own encrypted copy). Moving it is a
  stored-data change and waits for the database question.

Same look. Browser only. No migration.

## Top bar menus open over the deal pop-up (12 December 2026)

With a deal open, the Notifications tray, the compliance menu and the
account menu opened behind the New transaction pop-up. The pop-up is drawn
on the page itself, so lifting the top bar inside the desk could not put
its menus above it. Found on the overnight staging walk.

- `OverDeal` in `os-src/cdos-os.jsx` draws one of these menus on a layer
  of its own (`.mb-over-deal`, `os-src/york-os.css`) while a deal is open,
  sized and placed like the bar or button it hangs from, so it opens where
  it always did. With no deal open nothing changes.
- Clicks inside the lifted menu no longer close it; text size carries over.
- `tests/e2e/deal-pop.spec.ts` checks the tray is the thing on top.

No migration. No stored data changes.

## Till times follow the desk's clock (12 December 2026)

The Cash Drawer wrote its own times. The session line and "since" said
"07:15 p.m." in 12-hour form while "Last counted" said "19:15", and both
used the browser's zone, so a laptop in another zone showed another hour
for the same Toronto till.

- `clockOf`, `atLabel` and the closed-at stamp in `os-src/cdos-till.jsx`
  now call `window.CDOS.deskTime` and `deskStamp` with the desk's Time
  format setting and the branch zone, like the rest of the desk.
- `tests/desk-time.test.mjs` drops the till from the baseline of screens
  that still format times themselves.

No migration. Stored stamps are unchanged.

## A till takeover never replays an earlier takeover's answer (CD-52, #543, 11 December 2026)

Taking over a till made a fresh retry key on every press. So a retry after
the network dropped could hand the till over twice, and nothing kept a
later takeover from being an old answer if a key were ever reused.

- `window.CDOS.Backend.retryKey()` (`os-src/cdos-backend.js`) keeps one key
  for one attempt: the same counts sent again after a failure get the same
  key, changed counts get a new one, and `done()` after a success drops it,
  so the next takeover, even with the very same counts, is a new request.
- The till's Take over sheet (`os-src/cdos-till.jsx`) uses it.
- `server/tests/till-takeover-key.test.ts` runs the real backend file and
  checks all three cases, and that the source and the built desk use it.

## A simulated shop runs ten days, and the structuring watch keeps to its seven days (CD-323, second slice, 12 December 2026)

Builds on the first slice. Still sandboxed: nothing runs on staging or live,
and nothing is added to the database's shape.

- `planRun` in `server/src/simulation/generate.ts` plans ten days, oldest
  first, each one a `planDay`, from one seed.
- Two plants cross days. "Spread" is four deals on four days, all inside
  the seven-day window, so the watch must name that customer with all four
  deals and their exact total. "Edge" is three deals eight to ten days
  back and one today: together over the line, but only one is inside the
  window, so the watch must not name it. Each day's own plant must be
  named while its day is inside the window and not after.
- The test posts each day through the real quote and post routes, then
  moves that day back in time in its own database (the deal-row trigger is
  off for that one statement, as other ledger suites do for clean-up).
  The books must still reconcile across all ten days.
- Checked against a wrong window: with the watch set to ten days, the test
  fails.
- Still to come: business-date close and open between days, five shops,
  five years, more plant kinds, and the filing block for a simulated shop
  (needs a database change, held).

## A simulated shop runs a day through the real routes (CD-323, first slice, 11 December 2026)

A first, sandboxed piece of the simulation harness. Nothing runs on staging
or live, and nothing is added to the database's shape.

- `server/src/simulation/generate.ts` plans one shop's day from a seed: the
  same seed always plans the same day. Customers have messy names (stray
  spaces, odd case, accents) and every one starts with `SIM `. Amounts carry
  odd cents. Deals buy and sell USD, EUR and GBP against CAD.
- A plan carries its plants, problems put there on purpose. This slice
  plants structuring: four cash deals from one customer, each under the
  CAD 3,000 ID line and the CAD 10,000 reporting line, together over it.
  Normal customers stay under a third of the line for the whole day, so
  only a plant can be flagged.
- `server/src/simulation/check.ts` holds the read-only checks: every deal
  has a journal, every journal balances, and the till holds its opening
  plus its movements, per currency.
- `server/tests/simulation-shop.postgres.test.ts` runs the day through
  `POST /api/quotes` and `/post` on a test shop in its own database, then
  asks for all three checks and for the structuring watch to name the
  planted customer and nobody else.
- Still to come: many days with business-date close and open, five shops,
  five years, more plant kinds, and a hard block on filing for a simulated
  shop, which needs its own marker on the shop (a database change, held).

## A quote never lasts past five minutes (CD-56, #547, server part of CD-211, 11 December 2026)

`QUOTE_TTL_SECONDS` was read as any number, so an hour, a day or a typo
made a rate that could be posted long after anyone stood behind it.

- `server/src/quotes/ttl.ts`: a whole number of seconds from 1 to 300 is
  used; missing, blank, a fraction, 0, negative, over 300 or not a number
  falls back to 60. Quote creation uses it.
- Boot no longer refuses to start on a bad `QUOTE_TTL_SECONDS`; it warns
  once and uses 60. The other two number settings still refuse.
- Posting an expired quote and posting a quote twice were already refused
  and are still tested in `quote.postgres.test.ts`, which now also checks
  that `QUOTE_TTL_SECONDS=3600` makes a 60 second quote.
- Not in this PR: the desk timer following the server's `expiresAt` and
  dropping the 15 minute `rateLockMins` setting. Those change the timer and
  Settings screens and wait for a design pass.

## Names in account emails are escaped (CD-160, CD-161, 11 December 2026)

The verification email put the business name into its HTML as typed, and
the password reset and CurrencyDesk ID emails did the same with the staff
name, sign-in ID, temporary password and ID. A name with `<` or `&` in it
could break the email or carry markup into it.

- `verificationEmail`, `tempPasswordEmail` and `cdIdEmail` in
  `server/src/email.ts` now pass every interpolated value through `esc`
  from `server/src/emails/design.ts`, the same helper the designed emails
  use. The plain-text bodies and subjects are unchanged.
- `server/tests/account-email-escaping.test.ts` sends a hostile name
  through each one.

No migration. No change to who receives these emails or when.

## The Assistant window asks the server (CD-326, 11 December 2026)

The AI Assistant window built a summary of the desk in the browser, with a
margin figure shown to any role, and sent it to a model that only exists
inside a design preview. On a real desk it always said it could not reach
the model.

- The window now asks `GET /api/assistant/status` when it opens and sends
  the conversation to `POST /api/assistant/messages`
  (`Backend.assistantStatus`, `Backend.askAssistant` in
  `os-src/cdos-backend.js`). The server reads the book as the person signed
  in and keeps the key.
- `deskSnapshot` is gone, and so is the browser's margin arithmetic. The
  window takes only `me`.
- When the server says no (not set up, not Premium, role off), the window
  shows the server's sentence, says Off in the header and disables the
  input. A failed question stays on screen with a short notice and is not
  sent again as context.
- The starter questions are ones the server's reads can answer: the day's
  takings, the till, the vault, what the desk holds.
- `compliance-due-count.test.ts` no longer checks the assistant's count of
  reportable deals, because the window no longer has one. The dash ratchet
  drops by 5 in `cdos-apps.jsx` and the built `web/app/os.js`.

Same look and layout. Needs the server route from #908. No migration.

## The desk assistant answers from the server (CD-326, 11 December 2026)

The AI Assistant window called a model from inside the page, which only
works in a design preview. The model is now called from the server, with a
key only the server holds, and it reads the desk through the same services
as the screens.

- `POST /api/assistant/messages` takes the conversation (up to 20 turns of
  4,000 characters, starting and ending with the person's question) and
  answers `{ answer, reads, outcome }`. `GET /api/assistant/status` says
  whether this person can use it and, if not, why
  (`server/src/assistant/`, registered from the ledger routes).
- Who may ask: the ledger's session and workspace check, a Premium plan
  (`PLAN_NOT_ENTITLED` otherwise), and every role but a teller
  (`ASSISTANT_ROLE_OFF`) until Settings has a switch for it.
- Four reads, run as the person asking: `desk_summary`, `desk_position`,
  `till_balances` (now one function shared with its route, so it withholds
  the same amounts) and `vault_position`. Reads that carry client details
  (customers, structuring watch, filed reports) are left out until the
  owner decides whether client details may go to the model provider.
- At most 6 reads and a fixed answer length per question. A refusal from
  the book reaches the model as its code only.
- One audit row per question, `assistant.question`, with the model, the
  reads, the outcome and token counts. The question and answer text are not
  kept.
- Settings: `ANTHROPIC_API_KEY` and `ASSISTANT_MODEL` (render.yaml,
  `sync: false`, no default model in code). Missing either answers 503
  `ASSISTANT_UNAVAILABLE` and the server boots as before.
  `ASSISTANT_DAILY_QUESTIONS` (default 100) caps questions per desk per day
  in server memory, as a guard until the monthly AI credits have their
  table. Do not set the key on live before the credits land.

No migration. The browser window still uses its preview model; moving it to
this route is the next step.

## Browser tests no longer share one signup allowance (11 December 2026)

CD-155. All browser tests run against one seam server, so earlier tests
could use up its signup allowance and a late UAE or UK onboarding journey
got 429. Before each test the shared fixture now clears the signup
history on that server through `POST /api/test/reset-signup`, which exists
only under the same local-only gate as the desk reset and is not in the
production bundle. Each test still runs under the real limit of eight
signups an hour from one address (`SIGNUP_IP_MAX=8` in the Playwright
server), and the CI browser job no longer raises it to 16. Production
signup is unchanged. This re-cuts #688 onto staging.

## The board rate field no longer says "Rate unavailable" before an amount (11 December 2026)

On a new transaction, the Board rate field read "Rate unavailable" until an amount was typed and the server had priced it, which read like a fault. It is now empty, with "Enter an amount" in grey before an amount and "Pricing…" while the server prices it. "Rate unavailable" shows only when an amount is in and no rate came back. The field still shows the server's full rate once priced, as before. Browser only (`os-src/cdos-txmodal.jsx`), no server change, no migration. `tests/e2e/quote-truth.spec.ts` checks the pricing state.

## Transfers are off for a real shop until the server keeps them (CD-111, #599, 11 December 2026)

Transfers (EFT) live only in each browser's local storage. A wire with no
server record is a wire nobody can report, so until transfer records are
kept on the server (#597) a real shop cannot send or receive one.

- `POST /api/ledger/remittances/send` and `/receive` answer 422
  `TRANSFERS_NOT_AVAILABLE` for a real shop, for every role, before the
  customer is screened, before the idempotency row is read and before
  anything is written (`server/src/ledger/transfers-gate.ts`, run from the
  routes with the application database). Each refusal is audited as
  `transfer.refused_real_shop` with the route and the retry key only.
- A test shop (`tenants.is_test_shop`: the staging demo, the staging
  door's shops, and a test harness's shops through `markTestShop` in
  `seed.ts`) keeps them. Settling or writing off an obligation is not gated.
- Every desk sign-in payload (`deskUserPayload`, so password and
  Google/Microsoft sign-in), `/api/auth/me` and the sign-up answer carry
  `transfersAvailable`. The desk turns Transfers on only for an explicit
  `true`: for anything else it drops the app from the app bar and the
  phone's More list, says why in its place and in Settings > Transfers, and
  Compliance builds no EFT cluster from the browser's store. Nothing already
  in a browser is deleted.
- Local `dev:prototype` on PGlite is a real shop, so Transfers are off there.
  Switching on later needs #597's records and the shop's FINTRAC
  registration listing money transferring.

This re-cuts #671 onto staging (#671 was based on main). No migration.
Staging's sanctions hold (`screening-hold.postgres.test.ts`) posts
transfers on the demo shop, so that harness now marks it a test shop, as
#671 did for the other harnesses.

## Settings drawn to the new design (11 December 2026)

On `feat/settings-design`, based on `staging`. Jakob asked for the new
Settings designs to be brought into the desk, to be updated from here on.
The Settings window now follows the Settings design file: a 262px rail with
search first, a white My account card, and the groups Pricing, At the
counter, Clients & compliance, Branches & team, Reports & tools, Business
and You, each item with its app icon. Every section opens with a small
group eyebrow, a serif title and one line on what it is for. Rows in a
group draw as one white card split by hairlines, with bold labels and
softer help; segmented controls are a grey track with a raised pill, and
switches are green when on. Rates & fees is now the Rate board, grouped
as Market rates, Pricing, Spread by currency, Margin guardrails and
Pay-out, with its Save in a dark bar that stays in view. Locations, tills
& people is now Branch network, Billing & plan is Billing & payment, and
Staff roles & permissions is Role presets. Business profile, the FINTRAC
identity and Receipts content are label-left rows, and My account follows
the design's order with a three-way Theme control. No setting, settings
key, control or role rule was removed, and the server is unchanged. The
design's rows with no server behind them (rate feed interval and fallback,
publishing rules, the Dashboard, Audit Trail and AI Assistant sections,
locked-till take-over, desk and receipt language, an unsaved-changes bar
across all sections) are not built. The e2e specs that found the rail by
its old 212px width now use `.settings-nav`, the rates and deal specs use
the Rate board name, and the dash ratchet baseline drops to the new,
lower counts.

## The CurrencyDesk mark opens Settings (11 December 2026)

Pressing the CurrencyDesk mark at the top left still opens the desk menu. Its first row is now **Settings** (gear, "shop & desk"), which opens the Settings window, in place of **Home**. Jakob asked for this on 11 December. The row shows only to someone who may open Settings (`canSettings`: the owner, or a teller when Settings → Permissions allows it). Anyone else still sees Home there, which clears the desk as before. The mark's name follows the row: "CurrencyDesk OS: settings and layout" or "CurrencyDesk OS: home and layout". The App Store, Dock, Rate ticker, Text size and More room rows are unchanged. Home stays reachable from the bell's Show cards. Browser only; no server change, no migration. `tests/e2e/desk-menu.spec.ts` covers the new row.

## A pricing change is on the audit trail (11 December 2026)

CD-82 (GitHub #567). A manager or the owner could change spreads, pinned
rates, the fee, rounding, the rate-hold time or a guardrail, and nothing
recorded who did it. A save to `PUT /api/tenant/state` that moves one of
those keys now writes one `settings.pricing_changed` row: the staff id,
name and role, and each key that moved, before and after. The keys are
`PRICING_KEYS` plus the owner's guardrails, as `AUDITED_PRICING_KEYS` in
`server/src/state/owner-settings.ts`. An echo of the stored values writes
no row, and a refused save writes only its refusal. The desk saves
`cdos_settings` as JSON text or as an object, and both are read. The audit
trail names it "Pricing changed".

This re-cuts #669 onto staging. #669 was based on main and its claim lapsed
(last touched 16 November).

Checked with `server/tests/pricing-settings-roles.test.ts`.

## The market-rate sync runs on one instance at a time (11 December 2026)

CD-54 item 2 (#545). Two server instances could fetch, store and
auto-publish the same market-rate cycle at once. Both sync entry points now
take one transaction-scoped Postgres try-advisory lock, `(1128550996, 1)`;
embedded PGlite takes the same lock. Freshness is read under the lock. A
busy instance skips the cycle and retries on the existing ten-minute
failure interval. Fetch, snapshot and auto-publications share one
transaction on one connection: a primary failure rolls the cycle back, and
a failed follower branch rolls back to its savepoint and is named. The
provider wait has a ten-second deadline; a timeout or lost connection fails
the cycle and a late provider answer cannot write. Snapshot and board times
use `clock_timestamp()`. Public-answer caches are cleared after commit.
For the status page, a busy skip counts like a fresh skip, not as a rates
failure. Manual publishing, pricing, rate locks and provider credentials
(item 3) are unchanged. No migration. This re-cuts #702 onto staging.

## The tenant plan upgrade test proves the gate and never touches Postgres (11 December 2026)

CD-3 (#399). The test "upgrading back to pro lifts the ledger gate" in
`server/tests/tenant.test.ts` used to pass on any answer other than
`PLAN_NOT_ENTITLED`, including an error from its dummy Postgres host, and
timed out when that error came slowly. It now sets Basic, expects
`PLAN_NOT_ENTITLED`, upgrades the same tenant to Pro, and on the same
session with a missing workspace expects `SCOPE_DENIED`, which is checked
before any ledger query. A guard makes any Postgres connection fail the
test. Tests and `docs/DEVELOPMENT.md` only; entitlement and ledger
behaviour are unchanged. This re-cuts #693 onto staging.

## The server owns the deal fee (CD-14, #457, 11 December 2026)

On `fix/cd-14-deal-fee`, based on `staging`. The owner's decisions of 11
December 2026 replace the older #457 ruling. The server now works out the
shop's fee for a deal from Settings (`defaultFee`, `feeTiers`), with an exact
port of the browser's `feeFor` (`server/src/rates/deal-fee.ts`). Quote
preview and create return it as `pricingFeeCad`. Staff can still type
another fee, with no lock, no PIN and no required reason; a fee the browser
sends is the fee charged. Migration `101_deal_fee_pricing` (092, 093, 094
and 100 are claimed by open changes) adds `pricing_fee_cad`,
`fee_changed_by`, `fee_changed_at` (database clock) and `fee_change_reason`
to `quotes` and `ledger_transactions`, and `fee_warning_accepted` and
`fee_approved_by` to `ledger_transactions`. The quote trigger now freezes
the four quote columns too. These are ledger tables, so the migration does
not run on PGlite. Every posted deal whose fee differs from the shop's
writes `deal.fee_changed` to the audit trail. The row records the deal, who
made it, who changed the fee, the old and new fee, the discount and the
database time. Its Audit Trail line reads, for example, "CD-... · Deal by
m.costa · Fee changed by m.costa · Fee 10.00 to 1.00, 90.00% off · Discount
warning accepted".

Two owner-only settings sit in Settings, Rates & fees, under Default
commission. "Fee discount warning" (`feeDiscountWarnPct`) defaults to 50%.
"Past the warning" (`feeDiscountApproval`) is either Warn only (the default)
or Supervisor approves. A cut deeper than the line opens a question in the
deal pop-up. In warn mode the teller can post anyway, and the deal records
`fee_warning_accepted`. In approve mode, a supervisor, branch manager or
administrator types their PIN at the same till. The PIN check mints a
CD-140 step-up token (`deal.fee.approve`, bound to the quote), and the post
spends it. With no token the server answers 422 `FEE_APPROVAL_REQUIRED`.
With a token from anyone else, or one for another quote, it answers 422
`FEE_APPROVAL_REFUSED`. Raising the fee never asks. There is no setup step
for fees, so the settings are not in setup.

On a Canadian desk, the 3,000 ID line, the 10,000 large-cash line,
`cash_in_home` and the 24-hour total now count the cash handed over,
including the fee, counted once (`cashWithFee` in
`server/src/ledger/service.ts`). The fee can never take a deal from at or
over a line to under it. The post is refused with "This fee cannot be
changed. Ask a supervisor." (422 `FEE_BELOW_LINE`) and logged as
`deal.fee_change_refused` for compliance review.

In the deal pop-up, the fee is prefilled with the server's figure. It shows
"Shop fee 3.00" when changed, and the quote card reads "Customer gives CAD
203.00 (incl. fee 3.00)". "What this amount needs" and "Till after this
deal" include the fee.

Tests: `server/tests/deal-fee.test.ts` (pure) and
`server/tests/deal-fee.postgres.test.ts`. Not run when written. The compiled
`web/app` bundle needs a rebuild from `os-src`.

## The shop reporting zone exists on the server (11 December 2026)

CD-108, re-cut of #707 onto `staging` (#707 was based on `main` and used
migration 074, which is taken). Migration `100_legal_entity_timezone` adds a
nullable `legal_entities.timezone` with a nonblank check, no default and no
backfill; the boot DDL carries the same column and check for embedded
PGlite. `entityReportZone` in `server/src/ledger/entity-zone.ts` resolves on
the caller's held transaction: a valid entity setting, else the branches'
zone when they all agree, else the earliest branch by `created_at, id` with
`mixed: true`, else America/Toronto. That branch order is an implementation
convention, not a compliance rule. `GET /api/ledger/entity-zone` needs
`ledger:view`; `PUT` needs `compliance:thresholds`, which only the
administrator holds. A set or clear and its before/after audit
(`entity_timezone.change`) commit together, scoped to the session's tenant
and entity.

This is the server half only. The Settings screen is not built, and no
reporting consumer reads the setting yet; branch clocks, earnings access,
report windows and filing rules are unchanged. Details are in
`CASH_OWNERSHIP_INVARIANTS.md`, "Shop reporting zone". Checked with
`server/tests/entity-zone.postgres.test.ts`.

## A new shop's first day runs end to end (8 December 2026)

`tests/e2e/fresh-shop-day.spec.ts` is the walk the first engineering priority
asks for, on a shop that is created during the test by the product's own
doors. It applies on the public site, the operator approves it, the owner sets
the desk up and lands inside it, and signs in again by password and emailed
code. The owner then counts a CAD 10,000 float in, opens the till, puts a
customer on file, brings US dollars in, sells dollars and buys dollars back
off the board onboarding gave the shop, is refused an unidentified customer
over the identification line, counts the drawer and closes.

At the close the ledger's drawer equals a tally the test keeps for itself from
the float and each movement, in both currencies, and both close with no
variance. On the run of 8 December the new shop was on `pack-ca-v2` and closed
on CAD 10,470.28 and USD 2,681.56. Nothing touched the demo shop.

What this walk does not cover, so it is not yet the whole of priority 1:

- It drives the desk's own routes from the owner's signed-in page. It does not
  click through each screen. The demo shift gate works the same way.
- Rates: the shop trades off the starting board. The owner does not change or
  publish a board.
- KYC: the customer is put on file as already verified. No client file, ID
  document or ID check is walked on the new shop.
- No strong room. The dollars come in as a cash movement from the bank, not as
  a float from a vault the owner counted in.
- No remittance and no cheque on the new shop. The demo shift gate covers both
  on the demo desk.
- One till, one person, one day. No second day, no handover, no second staff
  member.

Checked on PostgreSQL 16 together with `a-day-at-the-desk` and
`customer-journey`: 26 of 26. Not run against hosted staging.

## Bank of Canada migrations renumbered to follow staging (11 December 2026)

CD-146 (#867) was built with migrations 090, 091 and 093. Staging has since
taken 090 to 092 (rate lock, held deals, desk lock), and open PRs claim 093
(#892) and 094 (#870). The Bank of Canada files are now 095
(`boc_daily_rates`), 096 (the threshold-rate columns on a deal) and 097 (both
rates on the deal, dropped series and the last pull). None of them has run on
any database, since #867 has not merged. Their SQL is unchanged apart from one
comment that named the old number. `server/tests/migrations.postgres.test.ts`
checks the new order. Staging was merged into the branch; the server-errors
change keeps staging's 57P01 rule and this branch's choice of whether to email.

## Fractional yen is refused at the money routes, with nothing written (11 December 2026)

CD-62 (#553). Route tests now prove that 1500.7 JPY is refused at three
doors: `POST /api/quotes` and `POST /api/quotes/:id/post` answer 400, and
`POST /api/ledger/exchanges` answers 422, each with code `INVALID_REQUEST`
and the message that JPY has no minor unit. Each refusal leaves the ledger
tables, quotes, quote events, overrides and audit events exactly as they
were (`server/tests/financial-state.ts` compares them). A whole 1500 JPY
then goes through. Tests only; no product code changed. This re-cuts #703
onto staging.

## A dropped idle database connection no longer stops the server (CD-59, #550, 11 December 2026)

Neon closes idle connections when it suspends a compute, and a deploy or
restart drops pooled ones. When that happened to an idle client, `pg.Pool`
emitted an `error` event that nothing listened for, and Node stopped the
whole process. Every `pg.Pool` the server makes now has a listener
(`attachPoolErrorHandler` in `server/src/db/pool-error.ts`): on the pool
for idle clients, and on each client it hands out. The pool drops the dead
client and opens a new one on the next query.

The log line holds the error's name, its code and a message cut to 500
characters with connection strings, `password=` style settings and
`user:pass@host` removed. It never holds the client object. After boot it
goes to the app's logger.

The query that was running when a connection dropped still fails, as
before (see 8 December: it is not run again).

Pools covered: the main database, the ledger, quotes, clients, ID check
credits, screening, the sign-in ledger pool, the demo populate and staging
PIN reset at boot, and the ledger migrate, ledger seed and staging CLI
scripts. Checked with `server/tests/pool-error.test.ts` and
`server/tests/pool-error-sites.test.ts`.

## Sign out ends the server session; a closed database connection is not an application error (8 December 2026)

Desk Sign out cleared the browser and left the server session open, so the
old cookie still answered. Sign out now asks `POST /api/auth/logout` after
the last save. That route revokes the session row. A later request that
still carries the old cookie is refused.

The admin Errors page was counting `DrizzleQueryError` with SQLSTATE 57P01
(`admin_shutdown`). Capture is `recordServerError` in
`server/src/monitoring/errors.ts`, called from the request error hook in
`server/src/app.ts` and from the process monitor in `server/src/index.ts`.
57P01 is Postgres closing the connection: Neon suspends an idle compute,
and a database restart during a deploy drops the pooled connections. Those
rows are not stored and not emailed. The request still fails, and the
public status answer still counts the database as not having answered. The
query is not run again. A write can commit and then lose the connection
before the answer returns, and posting it a second time can move cash twice.

Checked with `server/tests/auth.test.ts` and `server/tests/monitoring.test.ts`.

## Canadian lines are measured at the Bank of Canada's rate (8 December 2026)

Issue #631, ticket CD-146. PCMLTFR s.125 converts a foreign amount at the Bank
of Canada's published rate. The server measured the 3,000 identification line,
the 10,000 line and the 24-hour total at the shop's own board mid, and no Bank
of Canada rate existed anywhere in the code. With a board mid 2% under the
bank's, USD worth CAD 3,050 was valued at 2,989 and nobody was asked for
identification.

What is true now, on a desk with a Canadian pack and a dollar book:

- The bank's daily rates are pulled from its Valet feed at boot and every six
  hours, on the `RATES_SYNC` switch, and kept by date in `boc_daily_rates`
  (migration 095, from the earlier slice in #675).
- When an exchange posts, by frozen quote or directly, both legs are valued
  for the identification line. Cash the customer handed over is what the
  report and the 24-hour total use, stored as `cash_in_home`. The rate is the
  latest Bank of Canada rate whose publication (that date at 16:30 Toronto)
  is at or before the deal's own time. A frozen quote uses the time the quote
  was made. A direct post uses the post itself.
- The deal's price, spread and cost basis are untouched. They stay at the
  board rate. Virtual currency is not valued at the Bank of Canada rate.
- The deal stores the rate used and its own date, the source, the stale flag,
  and both the Bank's rate and the board rate with both dates and both CAD
  values (migration 097). Sources: `boc` when the Bank's rate is in effect;
  `boc_late` when it is 6 or more calendar days old or the last pull failed;
  `no_boc` when the Bank publishes none, with a reason `dropped`,
  `never_published` or `no_data_loaded`. A dropped series is RUB or SAR after
  2026-04-30, VND after 2019-12-31, or any series the last pull found 6 or
  more days behind the newest date in that pull. A newer rate clears it.
- Dollars paid in are taken as they are and nothing is converted.
- With no bank rate and no board rate the deal is over every line. An exchange
  cannot reach that today, because it is refused earlier for having no board
  rate, and the post refuses it in the same words if it ever does.
- The quote preview answers `threshold`: the value, its source, the stale flag
  and the bank's date. The deal form uses that figure for its tier. Before the
  server answers it uses the board, and a currency with no rate reads as
  unknown, which the form already treats as identification required. The old
  fallback to a rate of 1 is gone.

If the Bank of Canada rate for this currency is unavailable or stale, the shop's board mid is used. If the Bank of Canada no longer publishes this currency, the shop's board mid is used, as the ordinary course rate.

That is the owner's rule. A failed pull or a rate 6 or more calendar days
old uses the board mid and is flagged. It is not the higher of the two
rates. `LATE_BOC_POLICY` in `server/src/rates/boc-policy.ts` is the one
constant, set to `board`. A weekend or a holiday is not stale. The
Christmas gap from 24 to 29 December 2026 is 5 days.

The large-cash total uses one clock for the whole legal entity, from local
midnight to the next local midnight, including on a daylight-saving day.
The clock is the timezone of the branch created first (`created_at`, then
`id`). It is not the branch that is posting, and it is not the 3,000 line.
A deal is flagged for review when a late Bank of Canada figure would cross
the report line and the board would not, and also when a Bank rate in
effect would not cross it and the board would. The report follows the
figure that was used. `cash_in_home` holds that figure. The 24-hour total
(`cashReceived`) and the structuring watch read it because both are
compliance totals. The day's volume and the accounts read the home-currency
leg and `realized_pnl_home`, not `cash_in_home`.

The pull runs at boot, every six hours, and daily at 17:00 Toronto.
`BOC_SYNC` exactly `off` stops it, including on staging. Otherwise it runs
only when `STAGING` is exactly `1` or `BOC_SYNC` is exactly `on`. Live
sets neither, so live does not pull. `recent=20`. `GET /api/admin/health`
shows the last pull and the newest Bank of Canada date. `GET /api/status`
keeps `ok`, `service`, and `components`, and `components.boc` is `ok` or
`stale` with no timestamp. A failed pull, or a newest date 6 or more days
old, emails `ERROR_ALERT_EMAILS` or else `PLATFORM_ADMIN_EMAILS`. A
change of that state emails at once. The same state sends one reminder
a day, and no more than one of those notes in that day. The note says
the board mid is used. The desk screen still adds cash over the rolling
24 hours before each deal. The server's large-cash check is the entity day.

Not done: the form's own 24-hour hint still values earlier rows from the board
when a row carries no server figure; the server's check is the one that binds.
Cheques and remittances are valued in dollars already and are unchanged.
Deals posted before this keep the board value they stored; nothing is
backfilled, and the ticket's look back still applies if a real shop has traded.
The feed has not been pulled from this sandbox, which cannot reach the bank;
the parser is tested on the feed's shape.

Checked on PostgreSQL 16: `server/tests/canada-boc-threshold.postgres.test.ts`
(17 tests; the 8 that post a deal failed before the change),
`server/tests/boc-daily-rates.postgres.test.ts`, two new tests in
`server/tests/quote.postgres.test.ts`, and
`tests/e2e/canada-line-value-seam.spec.ts`. Not reviewed by Compliance. Not
checked on hosted staging.
## Server errors are kept, counted and emailed; a public status answer (8 December 2026)

A request that failed with a 500 used to write one line to the host's log.
Nobody was told and nothing counted how often it happened.

Every request that ends in a 5xx is now one counted row in `server_errors`
(migration 089), whether something was thrown or the 5xx was sent on purpose.
SQLSTATE 57P01 is the exception above: the connection was closed, and it is
not stored.
A failure outside any request is recorded on the way down too, best effort.
A row holds the error's class name, the SQLSTATE of a database failure, the
route as it was registered, the method, the status, the places in our own code
the stack passes through, first and last seen, and the commit. It never holds
the error's message or the URL that was asked for, because both can hold
customer data (`server/src/error-reason.ts` already forbids them in logs).
Recording never throws and is not awaited, so it cannot fail or slow a request.

The platform team is emailed once per distinct failure, then at most once an
hour while it keeps happening, and at most six emails an hour whatever is
failing. Recipients are `ERROR_ALERT_EMAILS`, or `PLATFORM_ADMIN_EMAILS` on the
live service when that is unset. Staging sends none unless `ERROR_ALERT_EMAILS`
is set. The alert goes out even when the row could not be saved.

The admin panel has an Errors page: open and resolved failures, how often,
where in the code, and Mark as resolved (needs `security:manage`, audited). A
resolved failure comes back if it happens again. Overview's health list has a
Server errors line for the last 24 hours.

`GET /api/status` is public and answers `api`, `database` and `rates` as `up`,
`down`, `stale` or `unknown`. It does not read the database, because a probe
that reads every few minutes would keep Neon awake. It reports what the process
has already seen. The cost: with nobody using the desk, a database that stopped
reads as up until the next person tries. It says nothing about the build.

Not done: no error is captured from the browser, no slow-request or
memory measure, no paging by text message, and the per-job timers (market pull,
sanctions fetch, site domains) do not report their own failures here yet.
`ERROR_ALERT_EMAILS` is not set anywhere. Not yet checked on hosted staging.

Checked with `server/tests/monitoring.test.ts`, `tests/e2e/admin-errors.spec.ts`
and the migration suite on PostgreSQL 16.
## The Audit Trail screen reads the server (8 December 2026)

The Audit Trail window used to draw twelve sample rows dated 18 June and
whatever the browser had noted since the page loaded. None of it came from the
server. The server has written every sign-in, staff change, posted and reversed
deal, till handover and policy change to `audit_events` and to the append-only
`ledger_audit_events` all along, and no route a shop could reach read them back.

`GET /api/audit-trail` now reads both as one list, newest first, 200 at a time,
with a cursor for earlier entries. A new permission, `audit:view`, is held by
supervisor, compliance officer, branch manager, administrator and auditor. It
reads the branches the person is authorized for. An administrator also reads
events that belong to the business and no branch. A teller does not hold it
and reads only their own events. Nothing outside the caller's tenant and legal
entity is ever selected. Rows about a client's file are read only by a role
that may open a client's file.

What is sent is a label in plain words, the person's name, and one short line.
From `audit_events` that line is built from an allow-list of detail keys, so
the email addresses, IP addresses and browser strings stored there are not
sent. A deal is shown by the reference on its receipt. An actor who is not this
business's staff is shown as CurrencyDesk support or System, never as an id.

With a server, the screen shows the server's rows and nothing else. It says
when it is loading, when there is nothing yet, and when the read failed, and a
failed read shows no rows. A teller's window is marked "Your own activity".
The sample rows remain only in the demo that runs with no server.

Who holds `audit:view` is a first choice and is Sol's to confirm. Not done: an
export, a server-side search (search and filters work on the rows loaded), and
the notes the browser keeps for itself (tagging a deal, opening a report) are
still not written to the server, so they no longer appear on this screen.

Checked with `server/tests/audit-trail.test.ts` (PGlite),
`server/tests/audit-trail.postgres.test.ts` (PostgreSQL 16) and
`tests/e2e/audit-trail-seam.spec.ts`. Not yet checked on hosted staging.
## Server dependencies brought up to patched versions (8 December 2026)

`npm audit --omit=dev` in `server/` reported ten advisories on staging. Four of
them were being held in place by the `overrides` block in `server/package.json`,
which pinned `fast-uri`, `find-my-way` and `brace-expansion` to versions that
have since been reported themselves. The block is removed. `fastify` is now
5.12.8 and `@fastify/static` is 11.0.0, and the packages they bring in resolve
to patched versions: `find-my-way` 9.10.2, `fast-uri` 3.1.9 and 4.2.4,
`brace-expansion` 5.1.4, `cross-spawn` 7.1.2, `glob` 14.0.8, `minimatch` 11.0.11.
No server source changed.

One production advisory is left: `zod` 3.25.76, where validating an oversized
constrained collection can exhaust memory. The fix is `zod` 4, a major version,
and `zod` is used in 39 server files. That is its own job and is not in this
change. Fastify's default request size limit of 1 MiB still applies to every
route that does not set its own, which bounds what most schemas can be handed. `vitest` stays at 4.1.10 because npm 10.9.9 crashes while
resolving 4.1.12 and later; the advisories left on it are development only and
never ship.

Checked with the server typecheck and the full server suite on a fresh
PostgreSQL 16 database: 242 files, 2,444 passed, 1 skipped. Not yet checked on
hosted staging.

## Settings sign-in setup (26 November 2026)

Settings now asks for fresh server confirmation before connecting or removing
Google/Microsoft. It accepts password plus an enrolled authenticator, or an
existing passkey on browsers supporting WebAuthn JSON conversion. Owners can
set up their authenticator and acknowledge the server-generated recovery codes,
then replace recovery codes after reconfirming. Setup secrets stay in component
memory and disappear on completion, cancellation or leaving Settings. Pending
requests are guarded and aborted on unmount, with a 30-second request budget.
The methods list uses the theme tokens, so the card and its text follow light
and dark. Confirm and continue is the primary button; while the request is in
flight it reads Confirming, the form is aria-busy, and Cancel stays enabled.
Cancel aborts that request and clears the password and authenticator code,
and a timeout clears those fields too. A wrong factor is described on the
field it belongs to. After a wrong password, a request for an authenticator
code, or a wrong code, focus returns to that field once it is enabled again.
The password-rule placeholder is not on this screen. The setup key is shown in groups of four; Copy writes
the raw key. Recovery codes can be copied or downloaded in the browser as
currencydesk-recovery-codes.txt. That file is built in memory and not stored
or logged. No QR is shown, because the repo has no QR library.

This supplies UI for the existing server endpoints; no auth policy, flags,
provider configuration, schema or signup flow changes. Passkey registration and
returning passkey sign-in remain unwired. Hosted staging still reported all three
methods unavailable when checked on 26 November. Real Google/Microsoft account
access, hosted configuration, device checks and release approval remain open.

## Which identity provider, and why a check stopped (25 November 2026)

`GET /api/idv/clients/:clientId` answers any signed-in desk role with `provider` (`persona` or `didit`), `ready` (`off`, `not_test_shop`, `not_configured`, `privacy_missing`, or `ok`), `checksEnabled`, `testShop`, and `sandbox`. The consent read returns the same `ready`, `testShop`, and `sandbox`. A missing read says the status is not available. Checks off say "Automatic ID checks are off. Check the ID in person instead." A ready Persona shop says "Automatic ID check uses Persona." and adds " (test)" when the key is a sandbox key. Didit is sandbox only, so a ready Didit shop says "Automatic ID check uses Didit (test)." Not configured and not a test shop say the automatic check is not available and to check the ID in person. The teller screen does not say staging. A missing privacy contact says the owner adds it in Settings, Clients and KYC. Customer consent is `consent-v0.3.10-draft` for Persona and `didit-consent-sandbox-v1` for Didit. Rows stored under `consent-v0.3.9-draft` or `didit-consent-sandbox-v0` still render the wording that was shown then, including the bracket placeholders. New consent uses "This shop" and "the staff at this counter" when a field is empty, and drops a privacy-policy or Persona notice sentence when there is no URL. That fallback wording is draft for Compliance review (CD-219). Didit customer copy needs Data and Privacy Lead approval before live (#825). Staging still refuses a customer link until `privacyReady` is true. The live lock and tier 4 are unchanged.

## Add contact saves, then the real ID check (25 November 2026)

Add a contact no longer offers the old priced verify step. The footer is Save contact and Save and check ID. Save contact closes when the server has created the file. The ID document is stored, and then the client list is read again. If that write fails, the desk says the ID was not saved. A desk that is not on the server saves and closes without an ID check. Save and check ID opens the teller ID check for the new client. Only creating a client gives up after 15 seconds, and the message tells the teller to check the client list before trying again. Recording an ID still stores the document before the list is read again. While the PIN pad is the top layer it takes the digits, including when a field behind it still has focus, and those digits are not written into that field. A disabled ID check button uses the muted surface and muted text. Quick, Verified, and Verified Plus no longer show a price. Skip on Add contact says Skip. Add the ID later. The identity check sentence follows the record: encrypted last 4 for an in-person number, server last 4 for a check with a number, no number stored for a scan with no fields, no number recorded when the number was unavailable, a hand-typed prompt when there is no check, and no sentence when nothing is on file. Sign-up and Early Access were not edited.

## Didit identity check, sandbox only (25 November 2026)

Didit sits behind the existing `IdvProvider` adapter. Persona is still the
default and still handles its own webhook. A shop stays on Persona, with
checks off, until an owner of a test shop selects Didit. A shop that is not
a test shop cannot select it. On Render (`RENDER` exactly `true`) Didit stays
unselectable unless the process is staging or `DIDIT_LIVE_ALLOWED` is exactly
`1`, and that variable stays unset. Off Render means `RENDER` is not exactly
`true`. A webhook also re-checks the test shop
and that lock before it writes. Missing
`DIDIT_API_KEY`, `DIDIT_WEBHOOK_SECRET`, or `DIDIT_WORKFLOW_ID` answers 503
`not_available`. Tier 3 uses the Basic KYC workflow. Tier 4 is off even
when `DIDIT_AML_WORKFLOW_ID` is set. An ID and selfie pass still needs ID,
liveness, and face match each passed. A counter ID scan
(`counter_id_scan`, label "ID scanned at the counter") uses optional
`DIDIT_DOC_WORKFLOW_ID` only, never the Basic KYC workflow. If that id is
unset the start answers 409 `DOC_WORKFLOW_UNSET`. A pass needs the ID
feature Approved and a server attestation: the staff user id, the role,
and the database clock. The attestation is refused with 409 unless that
scan is still in progress with the ID approved. The stored words are
face-match-v1: "The customer is in front of me. I compared their face with
the photo on this ID and they are the same person." A later declined,
expired, or review result clears that flag and cannot be attested into a
pass. After a pass, that later result writes a new not-a-pass row and
leaves the pass row as it was.
Without the attestation it is not verified.
`counter_full` ("Full check at the counter") is the Basic KYC workflow and
still needs ID, liveness, and face match. Failed and declined scans are
not billed, on every method. The webhook signature checks and the live
gate are unchanged. A test pass with no stored number reads Missing ID.
A failed, abandoned,
or declined scan is not billed. The webhook is `POST /api/webhooks/idv/didit`.
It checks the raw-body signature and a 300-second timestamp, and it is
idempotent on session id plus status. The decision body, the secret, and the
ID photos are not stored and not logged. Names and the sandbox workflow id
are in `docs/IDV.md`. On the teller ID check, a Didit shop shows
"What the customer does": "The link goes to the customer by email, or you
copy a text. The counter device is never handed over." "The customer reads the notice and chooses whether
to go ahead. If they say no, check the ID at the counter." "The customer
scans their ID and takes a selfie with Didit." "The result comes back to
this screen." Under that list: "Your shop is not billed for a check that is
declined, abandoned or expired." The link step says "The link goes to the
customer's email, or they get a copied message or the Copy link." A Persona shop does not show those steps.
A counter only shop does not show them either. Send on that screen posts
the Didit link by email. Copy link and Copy text stay on the same screen.
Text is copied, not sent. The email subject is "Your ID check link from"
the shop legal name. The message says that shop sent the link to complete
the ID check, then the link, then to ignore it or contact that shop at its
privacy email, or the privacy phone when both are on the shop record. The
officer name is not in that line. A shop that is not privacy ready, or
whose privacy email is missing or not valid, is refused and no message is
sent. The reply-to is that same privacy email. The send panel says the email
comes from the shop by name. Staging email goes only to an @staging.invalid
address. A missing Didit setup or a missing mail setup answers 503 and the
desk says the message was not sent. Quebec and a branch with no province
are refused with 409 before any email is sent.

## Microsoft sign-in and link (CD-276, 20 November 2026)

`SIGNIN_MICROSOFT` uses the same callback paths as Google. The authorize URL is the `common` authority. A returning person matches `tid` plus `oid` only. `sub`, email, and `preferred_username` are not keys. `tenants.ms_tenant_allowlist` null leaves that check off. A list refuses any other tenant id. The same oid linked in two shops returns a shop list and does not choose one. The flag still defaults off. With it off, `/login` does not show Microsoft and the Microsoft routes answer 503. When Google and Microsoft are both on, their buttons stack in one column so the Microsoft button stays inside the sign-in column at 1280.

## Google sign-in and link (CD-275, 20 November 2026)

With `SIGNIN_GOOGLE` off, `GET /api/auth/sso/google/start` and `/auth/sso/callback` answer 503 and `/login` is unchanged. With the flag on, and `SSO_SIGNIN_REDIRECT_URI` set to the exact staging callback, a linked teller finishes in `completeSignIn`. A missing account, an inactive account, the demo shop, and an owner who has not enrolled an authenticator or passkey plus a recovery code all get the same refusal and no new staff row. An owner who is ready is not given a session until the authenticator or a backup code is entered. The third wrong code on that pending sign-in spends it in the same statement that counts the miss, so a parallel burst cannot push the count past 3. A completed callback does not count toward the address limit. When that limit is reached the browser returns to `/login` and the page says to wait. A refused sign-in says it didn't go through. The owner confirm screen hides the passkey button until passkeys exist. Migration `084_platform_tenant` seeds `tnt-platform` with plan `premium` and slug `platform`. Sign-in only reads that row and answers 503 when it is missing. Linking a second Google account for the same person is a refusal. An owner who is already locked is refused before the code is checked, and replacing recovery codes deletes only that shop's codes. Linking needs a signed-in session and a step-up from the last five minutes, then `SSO_LINK_REDIRECT_URI`. Unlinking revokes that person's sessions. The client stub navigates only when the flag is on. The env names and the three redirect URIs are in `docs/SIGNIN.md`.

## Step-up and owner recovery codes (CD-273, 20 November 2026)

`POST /api/auth/stepup` sets a five-minute marker on the current session after the password is proved again. These routes answer 503 unless `SIGNIN_GOOGLE`, `SIGNIN_MICROSOFT`, or `SIGNIN_PASSKEY` is on, so they stay closed while every sign-in flag is off. Password alone is accepted only when the person has no passkey and no authenticator. Once either exists, step-up requires that factor. Wrong factor codes are counted in Postgres, 5 per 15 minutes for the staff member and for the address, and each miss is audited. A backup code is not accepted as step-up. `POST /api/auth/mfa/enroll/start` is only for an owner, only after that marker, and it returns the authenticator secret and ten recovery codes once. Only scrypt hashes of those codes are stored. Changing a staff role revokes that person's sessions, which a deactivation already did. An owner is not ready for identity-provider sign-in until a passkey or an authenticator is enrolled and at least one recovery code is unused. Identity-provider routes are still not registered.

## Shared desk sign-in core (CD-273, 20 November 2026)

Password sign-in, the emailed-code finish, and a username with no email address all finish in `completeSignIn`: active staff, a shop that is not suspended, a fresh session, the same `cdos_session` cookie, and `auth.login` with the method. `mustChangePassword` is still enforced by the password-change gate after that session exists. Sign-up's Google and Microsoft checks stay in `server/src/auth/oidc.ts` and are re-exported from `server/src/onboarding/sso.ts`. The passkey relying party is re-exported from `server/src/onboarding/passkey.ts`. Sign-in has its own verifier: RSA keys under 2048 bits are refused, Google's issuer must be `https://accounts.google.com`, and Microsoft's stored subject is `oid` with `tid`. Those sign-in functions are not wired to a route yet. `SSO_SIGNIN_REDIRECT_URI` must be exactly `https://<origin>/auth/sso/callback` and `SSO_LINK_REDIRECT_URI` exactly `https://<origin>/auth/sso/link/callback`, or that way in is not configured. Sign-up's `SSO_REDIRECT_URI` is unchanged.

## Staff sign-in identity tables (CD-273, 20 November 2026)

Migration 083 adds `staff_identities`, `staff_passkeys`, `auth_challenges`, `staff_recovery_codes`, and `staff_totp`, plus `tenants.ms_tenant_allowlist` and `sessions.step_up_at`. One identity provider subject can be linked in two shops, and not twice in the same shop. One staff member has at most one Google link and one Microsoft link. Challenges and recovery codes carry `tenant_id`. No sign-in route reads them yet. `ms_tenant_allowlist` null leaves the Microsoft tenant allowlist off. Flags `SIGNIN_GOOGLE`, `SIGNIN_MICROSOFT`, and `SIGNIN_PASSKEY` stay off. Sign-up, `/onboarding/sso`, and `SSO_REDIRECT_URI` are unchanged. Nothing in this change creates a staff row from an identity provider.

## Sign-in screens, UI only (CD-277, 18 November 2026)

The approved frames in `design/signin-sso-passkey-2026-11-18/` are on the desk as a new sign-in surface: passkey, Google, Microsoft, then email. States B through H are on the design preview. Flags `SIGNIN_PASSKEY`, `SIGNIN_GOOGLE`, and `SIGNIN_MICROSOFT` are off unless set. With all three off, `/login` is the sign-in that shipped before this change: email and password, no new buttons, and no new request. The new buttons call client stubs that return `not_available` and do not start OAuth, WebAuthn, or a session. That work is CD-273, CD-274, CD-275, and CD-276.

Sol's email change, now matched to the redrawn frames: A and C show the email field and Continue with email. A2 opens the password under that field for every non-empty address, in 240ms, and does not look up the account or its methods. Frame D is titled "Confirm it's you." on one line, with "Use a passkey or the 6-digit code from your authenticator app." under it, plus Use a backup code. The word PIN is not on D. The teller till PIN on frame E stays. The last sign-in method in Settings cannot be removed. No password strength rule was added. Sign-up and onboarding were not edited.

`/design-preview/signin` and `/design-preview/signin/<state>` render the frames with fake data. The server answers only for Host `currencydesk-staging.onrender.com` or localhost. Live hosts are 404. The page is noindex.

## Provider validation dependency composition (CD206, 17 November 2026)

PR800's exact `964beadf` full fresh PostgreSQL run completed with 2323 passed,
6 failed and 1 skipped. All failures were in the shared screening fixture
(inherited till/session state and consequential screening expectations). The
unchanged suite passed 14/14 alone on another fresh database. The failed full
result is retained; no ledger/browser phase ran on that head.

This composition incorporates reviewed PR801 exact `73dcf02e` unchanged: its
screening suite owns a migrated disposable database and drops it on teardown.
All financial assertions, signup production code and CD221 returning-auth
production files are unchanged by this composition. Both sides of the state
document are preserved. CD206 now holds the released heavy-run lease, owns
PG16 port58461 and browser4173, and will run the required final combined gates
on fresh databases. No integration, provider enablement or hosted approval.

## Signup provider failure and navigation recovery (CD-206, 17 November 2026)

Astra review of #795/#798 reproduced readiness-request retry loops and late
provider replies surviving Back. The additive correction keeps readiness lookup
one-shot per page load (including failure), parses its public response shape,
retires popup callbacks/watchers and device prompts on navigation, another method
or unmount, and ignores responses/advance timers from the abandoned attempt.
The callback window no longer claims a successful sign-in before server proof.
A response already committed by the server is not rolled back by browser Back;
the existing same-browser email-proof and resume rules remain authoritative.

Provider HTTP 408/429, client configuration errors and key-discovery errors are
unavailable responses, not guesses at an applicant ID. Only a token-endpoint
400 carrying the parsed OAuth `invalid_grant` code counts as a refused code.
No provider descriptions or token bodies are kept in errors/logs. Existing
request throttles, single-use state, email matching and proof are unchanged.

Validation: five client regression cases failed before the relevant correction;
all 79 signup client tests now pass. Four server refusal-classification cases
failed before correction; focused credential suite passes 36/36 with synthetic
signed tokens and local in-memory PGlite. Added browser regressions are pending,
as are full local PostgreSQL/browser final-head gates: CD221 owns the sequential
heavy-run lease. No new provider registrations, deployment or real provider /
hardware success. #799's Microsoft proof exception is not part of this correction
and remains a separate decision; current credential identity contracts and
CD221-owned auth/session/OS SignIn files are unchanged. CD206 remains In progress.

## Signup credential browser lifecycle (CD-206, 16 November 2026)

The page half of real Google, Microsoft and passkey sign-up
(`design/onboarding/signup-v2.1-bridge.js`, `design/onboarding/signup-sso.html`,
one build patch). "How will you sign in?" now draws only the ways in the server
can finish from this page's origin. It asks `GET /api/onboarding/methods` once,
the first time that screen draws; until it answers, all four show, as before.
The passkey shows wherever the browser can make one: a platform authenticator,
or a phone by QR (`getClientCapabilities`' hybrid transport), not only where a
fingerprint or face reader exists. A security key alone is not detectable, so
it is not offered on its own (pack §3.1 A.1); the browser's sheet still lists
one. Google and Microsoft: the return page hands code and state to its opener.
Where a provider page has cut the opener off (Cross-Origin-Opener-Policy;
Google already sends it report-only), it answers on a same-origin
`BroadcastChannel` and closes once the tab that started that exact round trip
(its state) acknowledges. Otherwise it goes back to `/onboarding` as on a phone.
The opener counts the popup as closed only after it has had the focus back for
a moment, and a late answer still finishes. A provider error (`?error=`,
e.g. cancelled) is one red line on the sign-in screen, in the popup and on the
phone return alike, and sends nothing; before, the phone landed on the ID
screen. The provider's code leaves the address bar as soon as the page loads.

For Sol (copy, not changed): the footnote "A passkey uses your fingerprint or
face on this device and never leaves it" is not true of a passkey made on a
phone by QR. Browser coverage: Chromium only, with a virtual authenticator and
a stand-in provider at `provider.invalid` that only redirects. That is not a
real Google or Microsoft sign-in, not Safari or Firefox, and not real hardware.
No server, session, money or CD-221 change. Not release, CTO or provider
acceptance.

## Signup credential provider readiness, server (CD-206, 16 November 2026)

The server half of making real Google, Microsoft, passkey and password sign-up
work (`server/src/onboarding/{sso,passkey}.ts`, `routes/signup-credential.ts`).
Google's own published example sends `email_verified` as the string `"true"`;
that string and the boolean now mean the same, and the string `"false"` is
refused. Before, the whole token was voided. An unconfirmed provider email is
`409 email_unverified` with its own line instead of "isn't the email you
applied with". A token-endpoint 4xx (spent or foreign code) is `400
sso_not_saved`; a 5xx, timeout or network failure is `502 sso_unavailable` and
no longer counts as a miss against the ID. `SSO_REDIRECT_URI` must be exactly
`<origin>/onboarding/sso` over https; a WebAuthn RP ID with no dot (other than
`localhost`) or a shared hosting suffix (`onrender.com`) is refused. New `GET
/api/onboarding/methods` answers which ways in this server can finish, with
public origins only (no secret, client ID, ID or email). It is also the safe
presence check for real configuration. The configuration table, the
staging/production separation and the stable `signup_credentials` contract for
CD-221 are in `docs/ONBOARDING.md`.

Microsoft, corrected: its ID-token and optional-claims references list no
`email_verified` claim and say `email` is mutable and not for authorization,
so the old note that it is an optional claim was wrong. Under the pack's
literal rule, every Microsoft account is refused. Changing that is a protected
spec exception for CTO and is not in this change. No migration, session, money,
CD-221 sign-in or `app.ts` change. Real provider and hardware runs are unrun:
nothing is configured on staging yet. Not release, CTO or provider acceptance.

## Current staging and tour-recovery composition — 16 November 2026

This delivery composition preserves staging `b18d4a56` (including Start on Day 1)
and exact PR793 dependency `f188f688`. The prior fixture `08965383` and server
`9853116e` passed their full local gates. Client `b88a9fcc` passed server, ledger,
dedicated staging and civil checks but failed the existing signup-tour motion
transition in the ordinary browser suite; that run remains failed under #792.
PR793 adds playback-driven recovery when a motion notification is delayed;
it does not establish the precise cause of the historical intermittent failure.
All original test assertions and timeouts remain. This composition keeps both
teams' documentation and the stricter sign-in provenance alongside the new
Day 1 route. Fresh exact-head review, full gates, Linux CI and protected-surface
CTO review remain pending; no hosted-returning or release approval is claimed.
Issues #769/#771 and the full-pack activation holds remain unchanged.

## Signup tour motion reconciliation (CD-206 / #792, 16 November 2026)

The signup tour now reconciles the current reduced-motion preference on its own
video playback events as well as the media-query change notification. Manual Next
stops the tour clock; previously a delayed notification could leave the clip moving
indefinitely. A changed preference pauses the video before React replaces it with
the poster and full captions. Normal playback does not schedule renders or another
timer. The capture listener is removed on component unmount. Frozen design, server,
auth, deployment configuration and sign-in ownership are unchanged.

Evidence: a browser regression withholding only notification delivery (preserving
the browser's real media-query state) failed at the unchanged 15-second visibility
limit before the fix, then passed. Original tour assertions/timeouts are intact.
The four tour tests pass three repetitions (12/12, no retries/skips) on the built
page and local PGlite seam; signup client tests pass 69/69, including listener/timer
cleanup and pause-before-render behavior. Full build, parse/public claims and
sanctions checks pass. The original intermittent full-suite trigger was not
reproduced in 25 instrumented isolated runs or 10 CPU-throttled runs; this closes a
confirmed missed-notification recovery gap, not proof of the historical browser
trigger. The failed CD206 integration, CD221 11834f2e and b88a9fcc full runs remain
retained. New full integrated/CI and hosted/hardware checks are pending. CD-206
remains In progress; CD-221 will consume the published additive dependency on
staging b18d4a56 for its returning-login delivery.

## Staging Start on Day 1, 16 November 2026

Staging's sign-in page has a second staging-only button beside "Start a fresh shop":
"Start on Day 1" (Sol, 16 Nov). One press opens a brand-new test shop on its first day,
signed in as its owner, so Day 1, Build my desk, the tour and the first apps can be
tried without walking the Early Access application or the sign-up. `POST
/api/staging/day-one` (`server/src/routes/staging-day-one.ts`,
`server/src/onboarding/staging-day-one.ts`) drives the real v2.1 services in process,
in the page's order: the staging door's reservation (written as the ticket branch of
`POST /api/enquiries` writes it, invited quietly), a generated password credential,
the ordinary 6-digit code handed back in process and never mailed, verify, a generated
strong PIN, the chapters (a one-shop Toronto exchange, CAD with USD and EUR, a small
opening count, the owner as compliance officer, the pack's ID line, no team), the
signature as "Staging Owner", the call stopped and the staging plan. It stops where a
staging owner stands before Open and answers once with the CD ID and the owner's
sign-in, plus the ordinary enrolment cookie. The sign-up page then asks the existing
`/resume`, `/staging-open` and `/open`, and Day 1 shows over the real Home with one
staging line giving the PIN and the sign-in. Every press is a new test shop. Nothing
calls Stripe, a mailer or the network, and nothing posts to the ledger. From the press
until the desk opens, the page holds on a neutral status ("Opening a staging test
shop…", then the shop's name) over a page that cannot be pressed: the prototype's
stand-in shop never shows, and nothing can drop the server's answer. If `/open` then
refuses, the hold lifts onto the plan screen, named, with the reason.

Gates: the route exists only with `STAGING` exactly 1; each request needs the staging
raw Host (forwarded hosts ignored), the `db_environment` staging marker before any
write, and the fixture's provenance before each write step. A cross-site or non-JSON
post is 403 before its body is read, and the sign-up page acts on `#day1` only when
the click in that tab left a timestamp under a minute old (`cdDayOne`, no secret), so a
link from another site does nothing. The per-address limit is shared with Start a fresh
shop (8 an hour; an IPv6 /64 now counts as one address for both), and Start on Day 1
adds a process-wide 30 an hour.

Known limits, recorded rather than hidden:
- The server signs the declaration, and the page posts the plan assent, without a person
  reading either. That is for the staging door's own fixture only (test shop, do not
  contact, `planChoice.staging`), and `staging.day_one` is audited. Compliance should
  know Day 1 shops carry server-signed records.
- The shown password is permanent (`mustChangePassword` false). It works through the API
  sign-in today (`login/start` answers with the code on screen for a staging test owner),
  but the sign-in screen cannot finish that sign-in until CD-221 shows the code. Until
  then the way back through the UI is the 12-hour desk session in that browser, or a new
  press. A screenshot of the Day 1 line is a lasting sign-in to that test shop.
- The shown PIN becomes 0000 when staging next restarts or deploys (the boot PIN reset).
- A reload while the press is answering, or before `/staging-open` answers, lands on the
  welcome screen and leaves an invited reservation with no desk. A reload after `/open`
  also lands on the welcome screen, without the line; `/app` still opens the desk on its
  session. Leftover reservations and test desks are not cleaned up.
- Hosted use needs the database marker (`npm run staging -- mark-db`), unverified as of
  this note; without it the button answers that the staging door can't open a shop.

Protected surfaces (sessions, provisioning): CTO review owed. Not release, CTO or
Compliance acceptance.
## Deterministic local signup dependency — 16 November 2026

The returning-login delivery stack includes PR791 at `63fb07a6` beneath the
sanctions fixture, server and client layers. Its seam-only HIBP transport
substitution preserves the production password parser, deadline and refusal
behavior; production entrypoints and hosted configuration are unchanged.
The previous `55912b2e` full run passed server, ledger and civil checks but
failed the signup reload browser case when the real breach service timed out.
That failure remains recorded under #789. Fresh exact-head gates and Linux CI
are pending on this composition; earlier results are not promoted to it.
The fixture failure/timeout-cleanup evidence limitation is retained: a failed
migration may leave its own disposable database behind with a loud cleanup
error. No shared ledger cleanup or financial assertion is weakened.

## Sanctions-hold fixture isolation, 16 November 2026

Issue #786 records six order-dependent PostgreSQL test failures reproduced on
unchanged staging: the sanctions-hold suite passes alone, but a preceding
earnings suite leaves a different holder on the shared demo till. The hold
suite now owns a uniquely named migrated disposable database and drops it
after closing its connections. All fourteen cases, financial assertions and
production ownership/screening rules remain unchanged. No shared ledger rows
are cleared to make the assertions pass. Final validation and review remain
pending; the original failed full run remains failed.

## Signup v2.1 rate website refusal, 16 November 2026

On Extras, "Your own rate website" (Coming soon) can be ticked, and the server
refuses it when the card step asks for a SetupIntent (`409 website_coming_soon`):
nothing reserves or bills the site yet. The refusal now carries its own line,
"Your own rate website isn't open yet. Untick it to carry on. Nothing was
charged.", and the page shows it beside the add-on with Extras open (and under
Open and in the card box), not "Card payments aren't available just now". The
owner's other choices stay as they were. The card retry is hidden, because it
cannot help. Unticking clears the line, and Payment asks for the card afresh.
Billing and what is charged are unchanged. To decide (Sol): the design reserves
the site now ("Reserve it now and you're first in line", "Rate website ·
reserved, billed from launch"); the server does not, and the page still shows
those design lines. Not release, CTO or Compliance acceptance.

## Signup v2.1 coming back carries on, 16 November 2026

Coming back to sign-up v2.1 now carries on where the owner stopped. This is
client only (`design/onboarding/signup-v2.1-{bridge,open}.js`); no server route
changed. A reload after more shops (screen 30) or adding a person (31) opens
registration or the team screen, where the prototype's own Continue goes, not
the ID screen that every way forward then refused. A new tab in the same browser
that types the ID resumes from its live enrolment instead of asking for a
sign-in again. Another browser, or one idle past the 24-hour enrolment, is told
its sign-in is set in the browser where it was chosen: signing in again from
elsewhere does not exist yet (CD-221). An open desk whose hand-off this browser
still holds asks `POST /open` before sending anyone to `/login`; after the
opening poll gives up, Check again asks once more instead of confirming the card
twice. A reload on Check your inbox lands back on it from a bare per-tab
`cdSignupInbox` flag ("1", nothing personal, cleared once the code passes); the
unreachable `enrolling` branch is gone. The Confirm record is headed with the
reserved address instead of the prototype's yorkfx. Not release, CTO or
Compliance acceptance.

## Signup opens only an invited application, 16 November 2026

A declined or held v2.1 application could still open its desk: the owner's
browser already held the SetupIntent secret, Stripe.js confirmed it, and the
signed `setup_intent.succeeded` provisioned the tenant and overwrote the
decision with accepted. Activation (card webhook and staging no-card Open) now
locks the enquiry under the account lock and refuses anything but an Invited
early access row with its ID (`not_invited`): nothing is provisioned, the
account is untouched, a `signup.open_refused` audit row is written, and the
webhook acknowledges the event so Stripe stops retrying but keeps no claim on
it: Stripe sends no second event for that intent, so once support invites the
application again, resending the same event from the Stripe dashboard opens
the desk (a manual step; nothing re-opens on its own). `POST …/open` issues
a desk session only for an application accepted for that tenant, and pipeline
moves are compare-and-set, so a stale decline answers `changed` instead of
overwriting an opened desk. Not done: revoking enrolment sessions or clearing
the intent when support declines, and detaching a card saved after a decline.
Protected surface (provisioning, money): CTO review required.

## Signup credential door throttle, 16 November 2026

A crowd of made-up CurrencyDesk IDs can no longer lock every applicant out of
saving a sign-in. Each in-memory throttle in `server/src/onboarding/cd-id-door.ts`
used to refuse every key once it held 10,000. About 1,000 addresses (one IPv6
/64), each sending ten well-shaped IDs nobody holds, turned every real passkey,
Google/Microsoft or password save into 429 for 15 minutes. A full table also
stopped locking connections on `/state` and dropped resends. Each throttle now
forgets the key it saw longest ago (`THROTTLE_KEYS`, 10,000), and a key that
keeps asking while locked stays locked. The credential routes count the
connection before the lookup and the ID only once it names a reservation, so an
unknown ID is a miss against its connection alone. The limits are unchanged: 12
per ID and 30 per connection per 15 minutes, and 10 misses close for 15 minutes.
The counters are still per process and per address. A sender rotating more than
10,000 addresses can outlast the per-connection counts, so durable shared
counters and /64 bucketing remain release review items. Protected surface
(auth): CTO review required.

## Signup staging payment refusal — 16 November 2026

If a synthetic staging reservation loses a fixture gate after verification,
`/payment` and `/plan` now return `503 staging_unavailable` before constructing
a Stripe client. A configured processor must never be the fallback for an
`@staging.invalid` address. The regression closes the database marker after
real credential/code/PIN/signature steps with a configured processor spy;
it failed before the guard and passes with no Stripe call or billing identifiers.
The shared staging-owner helper and CD221-owned authentication files are unchanged.
This is a staging walkthrough safeguard, not release or CTO acceptance.

## Signup v2.1 staging walkthrough — 16 November 2026

A synthetic shop from the staging door can now walk the real v2.1 page end to end on
staging: credential, the 6-digit code shown in the frozen "Staging code" row, PIN,
chapters, signature, plan, Open with no card, Day 1 in the real Home, sign out, and the
existing staging sign-in. Only that reservation qualifies: the staging runtime and raw
Host, the `db_environment` staging marker, and server-written provenance
(`owner+<h8>@staging.invalid`, `stg-<h8>`, stagingFresh, the staging do-not-contact
reason). It reuses the ordinary code limits, PIN, answers, signature, assent record,
provisioning and session upgrade. No Stripe customer, intent or `stripe_customers` row is
created, the live webhook is untouched, and the desk is a test shop. Ordinary reservations
and live are unchanged, and no `@staging.invalid` address is ever mailed. Hosted use
needs the staging database marker (`npm run staging -- mark-db`), which is unverified as
of this note; without it the page asks for an emailed code as before. Not release, CTO or
Compliance approval. The legacy sign-in screen does not yet show the staging sign-in code
(CD221 owns it).

## Signup v2.1 staging integration — 16 November 2026

Sol requested merging signup to staging. This integration combines the reviewed
signup stack through `c3586df9` (#773) with staging `b5fd8816`, preserving its
Persona, sanctions and paid service-plan changes. Published migration SQL is
unchanged: the runner tracks full IDs, so both signup and sanctions 075–077
remain registered; `081_idv_check_records` is already occupied. No database or
live service is changed by preparing this source integration.

The ticket remains In progress. Staging integration is not whole-slice or release
acceptance: atomic cross-table ID allocation/staff delivery, opening-count ledger
posting, first-exchange/backup-card billing, approved versioned compliance copy,
provider configuration, visual approval and protected-surface CTO disposition
remain recorded on CD-206. Existing review evidence below describes its own
source revision; the integration PR records checks on this combined candidate.

<!-- CD-206 review in progress; not whole-slice acceptance. -->
**Integrated review in progress:** signup now builds ordinary React code into
`web/app/signup.js`; it no longer uses the marketing dc-runtime compiler in the
visitor’s browser. Forward corrections exclude existing case-folded staff usernames during signup
issuance (the global allocator contract remains coordinated with CD221), separate card preparation from explicit version-bound agreement assent, and
guard stale client replies and exact count inputs. SAM opt-in/stop/reconsent now
uses attributable append-only evidence; payment cannot revive a later opt-out.
Test seed and in-memory code mailbox now require a local runtime, loopback
database/bind configuration and loopback request; deployment markers fail closed.
Signup has an account-menu sound switch and one frame-aligned response per click;
late sounds drop after 180ms. Physical Safari/Chrome speaker and AirPods acceptance
remains unrun. Day 1 now declaratively embeds a live-session Home in the existing
/app shell: scoped tenant setup, inert apps, no till claim and no invented cash.
Its prior mock chrome/station-picker underlay is removed for real launches.
An explicit Every deal choice survives both tenant/legal-entity provisioning and
OS hydration as zero. Draft opening counts stay in their entered currencies;
the page no longer claims a converted vault balance from prototype rates.
Payment-form failures now have an explicit retry, stale quotes cannot replace
current answers, and provider return navigation resumes the session-protected
opening handoff. Signup page queries are omitted from application request logs;
the page forbids referrers/caching and clears return query data from history.
Focused controls keep their native Enter action instead of accidentally advancing
the wizard; payment folds expose actual disabled states and phone controls have
44px minimum targets. All 38 states pass axe and Tab reachability on desktop and
phone (76 audits); axe gradient/occlusion and video manual checks are retained as
incomplete, not certified. The AOT lifecycle uses the last committed state so a
forced update cannot replay chapter focus; new-password autofill is enabled.
New v2.1 desks publish starting rates only from valid market snapshot entries for
selected currencies, with snapshot provenance. Missing rates remain absent; the
legacy provisioning fallback is unchanged. Snapshot-age policy still needs CTO.
The tour uses eight real /app recordings from an authenticated synthetic shop,
with explicit provenance and silent WebM/PNG assets. Reduced motion uses stills,
manual navigation and static HTML scenes; modal focus is trapped/restored and
background controls are inert. Tour currency, regulator, report and ID/officer
labels come from the reservation pack or an explicitly public Canadian example
pack. The prototype's remaining compliance/filing captions are not approval of
live submission capability and remain Compliance/Sol/CD156 review items.
Visual comparison now retains every difference and excludes only capture-proven
aria-hidden cdRise glyphs; monetary symbols are never blanket-filtered. The
reviewer-owned capture tool preserves full text and fails on missing captures.
Its real-DOM regression runs in the Playwright job; the Node-only CI job retains
the comparison regression without requiring a browser binary.
The final 38-state × five-size comparison and complete browser run are pending.
Pointer review found the fixed Account switch covered Back at phone sizes. It
now participates in the card/payment header layout; busy provider options use
native disabled semantics. Every visible control is checked for pointer access
across all 38 states at laptop and both phone widths. Capture now measures the
fixed product container as well as the document: the previous document-only
zero-scroll result was insufficient. Complete chapter introductions fit shorter desktop
viewports through column/padding changes, retaining their copy and actions.
Desktop Account uses a 26px target (above the 24px requirement), preserving the
card header height; phones retain 44px. All-state desktop checks also reject
card-body overflow, independently of the allowed payment-body scrolling.
The header stacks above the phase bar so Back's padded target stays clickable
where it extends below the shortened header; pointer checks cover this boundary.
Linux CI renders the signup text slightly wider than macOS and failed the card
check (ID resend 29px, confirm 16px). Short desktop cards may now grow to the
viewport less 24px, the split card's existing margin, instead of 92vh; the
review's Vault count row keeps the prototype's own count note instead of an
always-on second line. macOS geometry is unchanged or back on the prototype.
The phone 44px target floor no longer narrows the hero action (Open it) below
the prototype's own 260px width.
On Day 1 the Account/sound control sits in the welcome card instead of the
viewport's top-right corner, where it covered the real Home's owner name and
avatar on desktop and phone.
The wider-text emulation runs off Linux only: Linux CI measures those metrics
natively, and the native fit checks passed there after the card change.
Address-provider failure logs retain only the operation and HTTP status, never
the provider body or transport exception that can echo applicant data.
Full integrated acceptance, staff/cash/billing handoffs, telephony and
protected CTO review remain open.

**2026-11-16, the every-exchange ID line is enforced at the counter.** Sign-up
stores `id_threshold` 0.00 for "every exchange" and opens every desk on
`pack-ca-v2`. That pack's split gate read zero as no desk line and identified at
CAD 3,000, while Settings said 0.00. It now reads zero as a stated line: an
unidentified customer is refused at any amount, and the foreign-exchange ticket
is asked for on every exchange. NULL still follows the pack. A desk number still
cannot lift the CAD 1,000 lines. Other country gates still drop a zero; nothing
writes one for them today. Compliance and CTO review are required.

**2026-11-16: failed sign-up activation logs.** When the Stripe webhook's
`setup_intent.succeeded` fails to open a v2.1 desk, the log keeps only a
bounded reason: the error's class, the Postgres SQLSTATE, and the Stripe event
id and type. It no longer logs the error itself, whose message and params held
the owner's email, password and PIN hashes and full CD ID on every Stripe
retry. Outside `/api/onboarding/` (which already had this rule), a database
query error on any route is logged the same way and answered 500
`temporarily_unavailable`, not Fastify's default body that echoed the SQL and
bound values. That covers the Early Access form and the admin CD ID reissue.
Other errors keep Fastify's default handling. The rule is
`server/src/error-reason.ts`.

**2026-11-15 — sign-up credential review corrections.** New v2.1 password and
PIN hashes use pinned Argon2id; the shared verifier still reads existing scrypt
hashes. WebAuthn now requires explicit RP/origin configuration. Malformed breach
responses fail closed, and OIDC parses provider responses and rejects future
validity/other authorized parties. The page, Day 1, provider/device verification,
remaining server review and protected-surface CTO approval remain outstanding.

# PROJECT_STATE — what is true now

This document describes the present. It is not a changelog (git history and
PRs are the changelog) and not a roadmap essay. Every PR either updates it or
explicitly records that it was reviewed and needed no change — CI enforces
this (`scripts/check-repository-governance.mjs`).

## What CurrencyDesk is today

A multi-tenant SaaS operating system for currency-exchange houses. One
sign-in gives a desk its rate board, ledger, quotes, transfers, cheque
cashing, clients/KYC, compliance thresholds, alerts and filing records
(a filing is sealed and recorded in the ledger; submission to the regulator
is not automated), till/vault cash, and reports. CurrencyDesk also hosts
each customer's public storefront (live rates, converter, SMS rate quotes)
on their own domain, and runs a growth pipeline (lead research + outbound
calling) for its own sales funnel.
Deployed as **one Render web service** (`render.yaml`). Live auto-deploys from `release`. Its compute plan is the paid plan `1c-2g` (1 CPU, 2 GB), set by the owner. Do not set it back to free.

## Current product milestone — Shop-Ready Core v1

**CD-221 browser evidence portability dependency.** The staff-switch and till
handover seam specs now use per-test Playwright screenshot output, with an
explicit `CDOS_E2E_SHOTS_DIR` override. This extracts only screenshot plumbing
from the existing CD-98 work; it does not consume the separate CD-97 financial
fixture rewrite. Production, money assertions and timeouts are unchanged.
PR760 (`f628484b`, into staging) records a static Opus acceptance and six green
CI checks; its local full-suite failures (#275, #321) stay open there. The signup
v2.1 stack carries the same patch (identical patch-id) so its full browser gate
can run; it is not a second implementation.
See [DEVELOPMENT.md](DEVELOPMENT.md#browser-screenshot-output).

One shop, one full operating loop, provable end to end: an approved operator
can go from Early Access → approval → onboarding → configured desk and rates
→ open till → quote and post FX transactions → acknowledge manual KYC
verification when the system flags it → receive internal compliance
alerts/work items → have the authoritative ledger, till and audit trail
update correctly → reconcile and close the day.

Automated KYC-provider integration, SMS delivery, calling-agent automation,
external rate publishing and other external integrations are useful next
layers — they are not blockers for proving this core loop.

## Current architecture (major components only)

- **Server** — Fastify + Drizzle, `server/src/`. API plus all static serving
  from the repo root behind an allow-list. Embedded PGlite in dev/test,
  Postgres in production; boot applies DDL + checksummed migrations.
- **The ledger** — server-side Postgres, `server/src/ledger/` + migrations.
  Append-only; the single authoritative book.
- **The OS** — buildless React in `os-src/` + shell `CurrencyDesk OS.html`,
  compiled ahead of time to `web/app/` by `scripts/build-os.mjs`.
  Production `/login` and `/app` serve that compiled shell
  (`/web/app/os.js`). `STATIC_INDEX` names the uncompiled shell as a
  fallback only; it does not override compiled output.
- **Admin panel** — `admin.html`, compiled to `web/app/admin.*`.
- **Marketing site** — generated into `web/` from `design/site/*.dc.html`.
- **Onboarding** — `web/onboarding.html`, generated from
  `design/onboarding/currencydesk-onboarding.html`.
- **Customer storefront** — `YorkFX/`, served at `/sites/yorkfx` and via
  customer domains. Customer pages are plain HTML and their own scripts;
  they do not load unpkg, Babel, or `react.development`. The design-time
  tweaks panel stays in the repo and is not referenced from those pages.

Full map, routes and build commands: `docs/REPOSITORY_MAP.md`.

## What is authoritative (where truth lives)

| Concern | Authority |
| --- | --- |
| Financial ledger — every balance, movement, P&L | Server Postgres ledger (`server/src/ledger/`). One book. The browser renders cash, never computes it |
| Customers / KYC files | Server: `desk_clients` (+ documents/images tables). `ledger_customers` is the ledger-side counterparty record — deliberately distinct |
| Published rate board | Server (`/api/rates`, publish cycle). `localStorage` on the storefront is a cache, never a second book |
| Tenant / session identity | Server sessions + CD-IDs; the server mints all identifiers. Switching staff replaces the session. The name on a deal is that session |
| Frontend truth | Sources: `os-src/`, `design/` (site, onboarding, emails), the root shells. `web/` and `web/app/` are generated output — never edited directly, CI-gated for staleness |
| Calendar days | An ID expiry, a date of birth, a cheque received day, a hold until day, and the till's business date are calendar days. Postgres stores the day. The desk reads that same year, month, and day. The machine zone does not move them. A till session and a handover stamp the branch's own timezone (`branches.timezone`), so a process on UTC still writes the branch's civil day. The menubar clock is a clock. It follows the desk timezone (`settings.timezone`) and the desk's time format, 12-hour unless the desk set 24-hour. |

## Production/build surfaces

`marketing site` (`/`) · `OS` (`/app`, `/login`) · `admin` (`/admin`) ·
`onboarding` (`/onboarding/:code`) · `customer storefront` (`/sites/yorkfx`)
· `server/API` (`/api/*`).

## Current active work

- **The server owns the deal fee (in review, CD-14, #457; 11 December 2026).** On `fix/cd-14-deal-fee`, based on `staging`. The server prices the fee from `defaultFee` and `feeTiers`. Staff may still change it; both figures are kept (migration 101), and every change is audited as `deal.fee_changed`. The owner sets a discount line (`feeDiscountWarnPct`, 50) and either a warning or a supervisor's PIN (`feeDiscountApproval`, CD-140 step-up `deal.fee.approve`). Canadian lines and `cash_in_home` include the fee, and a fee cut that drops a deal under a line is refused for compliance review. Compiled `web/app` needs a rebuild. Tests were not run when written.
- **A PIN proves one action, once (in review, CD-140, GitHub #630, PR 2 of the CTO's plan; 11 December 2026).** On `feat/step-up-tokens`, stacked on `fix/self-approval-guard` (PR 1); it re-cuts #674, which was stacked on #673 and based on `main`. Supersedes #674 once merged. `POST /api/staff/pin/verify` with an `action` (today only `till.handover.approve`) and a `target` mints a random token for the PIN's owner, stored as a hash in `staff_step_up_tokens` (migration 099; 070 in #674), bound to that action, that target and the shop, good for 120 seconds and usable once (`server/src/routes/step-up.ts`). The route that performs the action spends it with `consumeStepUp`, which refuses the wrong action, the wrong target, another shop, a spent or expired token, and the token's own owner as the person acting (the maker is not the checker); a refusal spends nothing. A default or weak PIN (the staging 0000) and a PIN somebody else issued mint no token. Without an action the route answers `{ ok }` as before, and the session's own right PIN still unlocks a locked desk first. The till handover accepts `approverToken` beside `approverPin` and would spend it after the self-approval check; the approver sheet is still off, so today it is refused like a PIN and left unspent. No screen change.
- **Maker and checker are two people on a till takeover (in review, CD-140, GitHub #630, PR 1 of the CTO's plan; 11 December 2026).** On `fix/self-approval-guard`, based on `staging`; it re-cuts #673, which was based on `main`. Supersedes #673 once merged. The approver a takeover names is compared with who is taking over and with who holds the till, both as the database has them, before the PIN is read and before the approver sheet's own switch (`selfApproval` in `server/src/ledger/till-control.ts`), so the rule stands whether or not that sheet ships (it is still off). A match is 403 `SELF_APPROVAL`, on the record as `till.handover.self_approval_refused` with both ids in the reason, and the till stays held. Migration 098 (069 in #673; 069 to 097 are taken on staging or by open PRs) adds `CHECK (approver_id IS NULL OR approver_id <> actor_id)` to `ledger_audit_events` (NOT VALID, then VALIDATE), so the table refuses such a row whatever the server checked; a ledger table, so not run on PGlite. PR 2 (an action-scoped, single-use step-up token) is re-cut on top of this one; PR 3 (a second approver behind a shop setting, if Sol says yes) is not built.
- **New transaction v2.8 in the desk pop-up, first pass (not reviewed, CD-316).** On `feat/new-deal-v28`, based on `staging`. Sol, 10 Dec 8:51 pm: put the v2.8 screen in and keep it rolling; the proper pass comes later. Over the desk only (the Ledger's own sheet and the phone are unchanged): the title in the serif with the kind as one chip that opens the six kinds (T); the customer as step 1; the customer gives and gets either side of the rate, on a line with the green dot that flips the deal (F), currencies as pills with their flags; "What this amount needs" at the top of the rail, from the rules in force (the ID line, the report line, where this deal sits); the strip at the foot (draft or frozen quote, which way, who, when, whose rules). Override is called "Change the rate" there. Under the deal, "On the record" says who it is for and what report this amount makes; the checklist is headed "Before you pay out". The amount they give takes commas as it is typed, keeps the plain figure, refuses anything that is not a figure, and stops at nine digits, getting smaller as it grows. Pricing, quoting, posting, the checklist and the ledger facts are the same code as before. The rail also has "Till after this deal": what this till holds now, from the ledger's own balances, plus what comes in and minus what goes out, added in whole minor units; it says when the fee is not in the figures, when another person holds the till, and when the drawer cannot pay. Not in this pass: typing the amount they get (the server quotes from what they give), the bill mix, the vault top-up, the count after posting, the two-way ID check, and a receipt number before the ledger gives one. Tests: `deal-pop.spec.ts` (+1); `phone-new-transaction.spec.ts` follows the new rate button name and checks the gets colour by whether it is quoted.
- **Locations for the owner; the till in the top bar switches till (not reviewed, CD-310).** On `feat/top-till-locations`, based on `staging`. Built to the design file's "places" and tenant bar parts. For the owner, the logo and the shop name open Locations: a plan of the branches with a pin each (green and pulsing where you are), a row per branch with its address, tills open and who is on, and one line on how location works. Here opens the tills at this branch; another branch asks with the coded change-location question ("You will be signed out") and then signs out, because the app signs in to one location at a time. Everyone else gets the tills at this branch from the same click. No branch record holds a map position, so the map is a plan, not a street map, and it says "Not to scale". The till that goes up beside the clock (ticker at full length, or More room) is now the same till switcher as the one below it, opening from the right; for a cashier it is a label. Tests: `top-bar.spec.ts` (+2), `desk-layout.spec.ts` (+1 and the till chip test opens the list).
- **Hold in the New deal pop-up, and the H key (not reviewed, CD-316).** On `feat/desk-lock-on-server`, based on `staging`. Built to the tools bar in the design file ("Hold in that screen (H) lands in the on-hold button on this bar"). Over the desk, the form's header has a Hold button beside Close; it is off until something is started, and it puts the deal on hold exactly as leaving it does. H does the same when no field has the cursor, so typing an H in a name is still typing. The Ledger's own form, which has no hold, is unchanged. Test: `deal-pop.spec.ts` (+1).
- **The till drop-down has Hand over and Open a till (not reviewed, CD-310).** On `feat/desk-lock-on-server`, based on `staging`. Built to the tenant bar in the design file (a short drop-down of the tills, who is on each, open a till, hand over, one line on changing location). The list of tills and who is on each, and the location line, were already coded. Under them now: "Hand <till> over", which asks for your own PIN first and then runs the existing hand-over, and "Open a till", which opens the Cash drawer app, where a till is opened. A cashier still sees their till with no chevron. Not here: opening a till from the drop-down itself, because opening a till is a count the Cash drawer app owns. The who menu (the name at the top right) also has "Add someone to today" for an owner or manager, which opens Settings, Employees, where a person is added and given their first sign-in; a cashier does not see it. Tests: `top-bar.spec.ts` (+4).
- **The tools bar shows where it will dock while it is dragged (not reviewed, CD-315).** On `feat/desk-lock-on-server`, based on `staging`. Built to the tools bar in the design file ("Drag the grip and a green outline shows where it will dock"). While the grip is dragged, a green dashed outline sits on the edge of the desk the bar will dock to (bottom, top, left or right, upright on the sides), and it follows the pointer; a nudge under six pixels shows none, and letting go removes it. Test: `desk-tools.spec.ts` (+1).
- **A locked desk is locked on the server (not reviewed, CD-319).** On `feat/desk-lock-on-server`, based on `staging` (stacked on the held-deals branch). Lock desk was a screen in the browser: it held against a reload and a wrong PIN, but removing it with developer tools left the server serving the session. Now Lock desk also calls `POST /api/desk/lock`, which marks the session (`sessions.desk_locked_at`, add-only migration `092_session_desk_lock.sql`), and a request hook before every route (`server/src/auth/desk-lock-gate.ts`, beside the must-change-password gate) answers 423 `desk_locked` while it is marked. Open while locked: the PIN check, switch, sign-out, who-am-I, Lock desk, and the sign-in doors and public routes; changing the password is not. The same person's right PIN clears the mark; a wrong PIN, or someone else's right PIN at the switch keypad, does not. `GET /api/auth/me` says `deskLocked`, so a reload or a fresh tab opens on the lock screen. Lock and unlock are audited once each (`desk.lock`, `desk.unlock`). Not here: locking by itself after idle time (the card's open question). Tests: `server/tests/desk-lock.test.ts` (4), `desk-lock.spec.ts` (+1: work is refused while locked, a fresh tab opens on the lock, the PIN gives it back).
- **Deals on hold are kept by the server; Settings has Deals (not reviewed, CD-317, CD-318).** On `feat/held-deals-on-server`, based on `staging`. Built to the On hold list and the Deals part of Settings in the design file. A deal left in the pop-up used to live only in the page, so a reload or a sign-out lost it. Now it is saved in a new table, `held_deals` (migration `091_held_deals.sql`, add-only), for the person who left it: who the customer is and the deal's type, currencies and amount as typed. No rate, no fee and no total is kept, because a picked-up deal is priced afresh. `GET /api/held-deals` lists only the caller's own open holds that have not run out; `POST` needs `quote:create`, checks every field and allows eight at a time (409 `too_many_held`); `DELETE /:id` ends one with a reason (picked up, dropped or posted) and only for its owner; `PUT /api/held-deals/settings` sets how long a hold is kept (1, 3, 7, 14 or 30 days) and is for administrators. Each is audited (`deal.hold`, `deal.release`, `deals.keep` with old and new). A hold whose keep time has run out is ended as `expired` the next time its owner's list is read or a hold is added, and that end is logged once with no person as the actor. The default is one day, kept in `legal_entities.held_deal_keep_minutes`, which is empty until someone sets it. On the desk the list is read on sign-in and every five minutes, Pick up opens the pop-up with the customer and amount back, and a sign-out keeps the holds, so it asks only about a hold that could not be saved. Settings, App settings, Deals shows the keep time (owner can change it, others read it), a link to the rate lock time, which stays in Rates & fees because the server guards it as a pricing setting, and what is always on. Not here: "until the till closes" as a keep time, because the till close does not end anything on the server yet. Tests: `server/tests/held-deals.test.ts` (5), `deal-pop.spec.ts` (a hold survives a reload and Pick up brings it back; a sign-out keeps it; the owner sets the keep time), and a `dropHeldDeals` helper so a spec never leaves a hold for the next one.
- **Cards fly, and the tray has quick decisions (not reviewed, CD-92, CD-94, CD-316).** On `feat/fly-and-trays`, based on `staging`. Built to the Home part and the bell in the design file. A deal that goes on hold flies from the form to the tools bar's On hold button, and Skip all for today sends each Home card up into the bell (`flyTo` in `os-src/cdos-os.jsx`: a copy of the card moves with transform and opacity only, the original is not touched, reduced motion skips it). The bell's tray has quick decisions where the desk already does the work and the person may do it: Unlock rates on the locked-rates row, and Follow the market on the out-of-date board row (the existing `PUT /api/rates/auto-publish`). A done row stays in the tray struck through, saying what happened, for this tab; a refused one says nothing changed. Not built, from the design: a quick decision for the cheque, ID and filing rows (the desk has no settled status for a returned cheque, and ID and filings are compliance, signed in their own apps), and sign-off with a PIN from the tray. Tests: `deal-pop.spec.ts` +1, `desk-home.spec.ts` +2. No server change.
- **More of the main screen from the design file (not reviewed, CD-92, CD-322, CD-315).** On `feat/home-more-cards`, based on `staging`. Sol, 10 Dec 4:51 and 4:52 pm: build what is not built yet on the home screen. Home gets three cards it lacked, each from a real record: cash running low (the ledger's position, `GET /api/ledger/position`, against the shop's reorder points in Settings, the same test as the Rates app's stock tab; opens the Vault); the rate board out of date (last published over a day ago, the market pulled since, the board neither following the market nor locked; from `GET /api/rates` and `GET /api/rates/market`; opens Rates); and MSB registration renewal, sixty days before the expiry the owner now keeps in Settings, Business profile (a new `msbExpiry` field; owner only; a compliance card, so it cannot be put off). The shell reads those three sources on the desktop and every five minutes; a read that fails leaves its card out. The rates menu under the badge: what the ticker shows is now Spot, We sell or We buy, kept for each person in their desk layout and also in the desk menu and Settings, Desk layout; sell and buy are the published rates priced the way the Rates app prices a published row (`ratesBoard.deskPair` over the row's spread or the board's margin), offered only when a board is published in the shop's own currency. Updates adds Lock for a busy hour. The menu shows the provider and the last pull. Lock for a busy hour is a server change: migration `090_branch_rates_lock_until` (add-only column `branches.rates_locked_until`), `PUT /api/rates/lock` takes optional `minutes` (5 to 480, only with `locked: true`, written to the audit log), and every lock check (the publish route, the market's auto-publish, `GET /api/rates`) reads a lock whose time has passed as unlocked, so nothing has to run to end it. The desk drops its own hold when the time passes and reads the server again. Search's summary row now shows a total: the Ledger's own `sumDealHome` over the deals found, in the desk's money, with the deals that have no home leg counted apart. Still not built from the design: till count sign-off and replies to rate alerts as Home cards (no record for either), the tray's quick decisions and sign-off. Tests: `server/tests/rates-lock.test.ts` (two more), `tests/e2e/rate-badge.spec.ts` (three more), `tests/e2e/desk-home.spec.ts` (one more), `tests/e2e/desk-search.spec.ts` (one more).
- **The dock holds the apps you live in (not reviewed, CD-320).** On `feat/dock-live-apps`, based on `staging`. Built to the app bar in the design file. On a desktop (wider than 430 px) the dock no longer shows Cash drawer, the assistant or Settings: the drawer and the assistant are on the tools bar and Settings is in the power menu (and under the person's name as View profile). They still open as windows, and who may open them is unchanged. It is one stylesheet rule; a phone has its own bar and is unchanged. The browser specs reached the Cash drawer and Settings from the dock in twenty-four files. Two helpers in `tests/e2e/fixtures.ts`, `openCashDrawer` and `openSettings`, now open each the way a person at the desk does, and those call sites use them. One assertion changed on purpose: `desk-thresholds-seam.spec.ts` proved "a manager has Settings, a teller does not" by the dock label; it now reads the power menu. No financial assertion changed. Checked locally, chromium: the twenty-four files and rates-readonly against a real book (60 tests), and the phone, window, layout, menu and tools specs on the embedded desk (54 tests). No server change.
- **Search lists recent customers before anything is typed (not reviewed, CD-315).** On `feat/search-recent`, based on `staging`. Built to the search in the design file. With the box empty, under All or Customers, Search lists up to five customers from the newest deals, newest first: only customers who are on file, and only for someone whose dock has both the Ledger and Clients. Typing takes over. The two Search tests that put a customer or a deal into the browser's copy of the desk now take it out again when they finish. Also here: on Home a skipped card slides out to the right before it leaves (not under reduced motion); in the dark theme the drawer and assistant icons on the tools bar take the button's colour so they can be seen; the desk menu's arrows point down when shut and up when open. Tests: one more in `tests/e2e/desk-search.spec.ts`. No server change.
- **The Ledger's New transaction opens the desk's pop-up (not reviewed, CD-316).** On `feat/search-new-deal`, based on `staging`. On a desktop the Ledger's own New transaction button now asks the desk to open the form, so every way into a deal is the same pop-up and a started deal that is left goes on hold whichever way it was opened. A Ledger filtered to one customer starts the deal with that customer. A phone, and a desk without the guided form (the Ledger file's own sheet is the fallback, and a browser spec relies on it), open the form inside the Ledger as before. Opening a deal from a text quote still goes through the Ledger. The top bar stays live above the pop-up only where the screen is at least 800 px tall. On a shorter screen the form keeps the whole height, as it always had: with 44 px less, a currency button near the bottom edge needed a scroll, and the currency list closes on a scroll. Checked against a real book: every spec that uses the form (cash-seam, quote-truth, reporting-seam, foreign-desk-seam, serbia-pack-seam, idv-counter, phone-new-transaction, phone-bottom-bar, desk-search, desk-tools). No server change.
- **Desk tools: the Cash drawer menu (not reviewed, CD-315).** On `feat/search-new-deal`, based on `staging`. Built to the tools bar in the design file. Cash drawer on the tools bar used to open the app. It now opens a light menu above the bar: the till this desk is on and its place, then Count the drawer (the Cash Drawer on its first tab), Move cash from the vault (the same float dialog the Cash Drawer's own button opens), Hand over to another teller (the same hand-over, after your own PIN), Reconcile and close the day for those who may close it (the Cash Drawer on that tab), and Open Cash drawer last. Every row is something the desk already does; the menu starts nothing by itself. `TillDrawer` takes one new prop, `openTab`, that only moves its tab. Not built: "open since" beside the till name (the shell is not told when the session opened), and the assistant's question box on the bar (Ask the desk still opens the app). Tests: one more in `tests/e2e/desk-tools.spec.ts`. No server change.
- **Search starts a deal for a customer, and has a Needs attention chip (not reviewed, CD-315).** On `feat/search-new-deal`, based on `staging`. Built to the search in the design file. A customer's preview in Search now has New deal beside Open in Clients: it opens the New deal pop-up with that customer's name already in it (and, because a deal that names a customer is a started deal, leaving it puts it on hold). The chips are now All, Customers, Deals and Needs attention. Needs attention is the same list Home and the bell show, built by the same `buildHomeCards`, so there is one answer to what needs someone. On its own chip it lists everything before a word is typed; under All it shows the ones that match the words. A row opens the same place its Home card opens. Still not built, from the design file: totals (the box counts deals and leaves adding across currencies to the ledger), totals by teller and by kind, and recent customers before anything is typed. Tests: two more in `tests/e2e/desk-search.spec.ts`. No server change.
- **New deal is a pop-up over the desk, and a deal that is left goes on hold (not reviewed, CD-316, first part; a browser-only slice of CD-317).** On `feat/new-deal-pop`, based on `staging`. Built to the tools bar in the design file. On a desktop, New deal (the tools bar, Search's New deal action) used to open the Ledger window and then the form inside it. Now the shell mounts the coded New transaction form itself as a pop-up over whatever is on the desk: the desk dims under it from below the top bar, the top bar stays live above it, and the tools bar steps aside while it is open. No Ledger window is needed. When the deal posts, the Ledger opens on it, as before. A phone keeps the Ledger's own sheet, and the Ledger's own New transaction button is unchanged. Leaving a started deal (the X, Escape, or a click outside) no longer loses it: it goes on hold. Its form stays mounted and draws nothing while it waits, so nothing is copied or rebuilt, the form's own rate lock keeps counting, and there is never a second form on the page; an empty deal just closes; Cancel in the form drops the deal. Held deals show on the tools bar as an amber "N on hold" button beside New deal, with a list (customer, amount and pair, Pick up, a small x to drop); folded, the dot carries the count. Up to eight. Each hold, pick-up and drop is written to the audit trail. A held deal belongs to the person who started it. What it is not yet: held deals live in this browser tab only. They are not on the server (CD-317 with CD-212 and CD-225 is still that work), so they do not follow the person to another computer, and a reload or a sign-out drops them; signing out with deals on hold says so first and asks. Nothing is posted and no cash moves for a held deal. The form is still the coded form, not the v2.8 layout from the design file; restyling it is the next part of CD-316. The card does not fly into the button. Code: `os-src/cdos-txmodal.jsx` takes three optional props (`deskPop`, `parked`, `onHold`) and changes only how it closes and where its overlay starts; pricing, quoting and posting are untouched. `os-src/cdos-os.jsx` holds the list of mounted deals and refreshes the book after a post with the same two calls the Ledger makes. Tests: `tests/e2e/deal-pop.spec.ts` (three, embedded desk) and one new test in `tests/e2e/quote-truth.spec.ts` against a real book: a deal started in the pop-up, put on hold (the book does not change), picked up and posted lands once, for the quoted amount, with the same till movement. No server change, no migration, no new API.
- **The people list says which till a person is on (not reviewed, CD-310, a small addition).** On `feat/rate-badge`, based on `staging`. Built to the "who" part of the design file. After the signed-in person's own PIN, the account menu lists the people who can be switched to. Each row now shows a green dot and the till that person is on, when the ledger has an open till session opened by them (`ledgerScope.workspaces`, read with `Backend.tillOccupant`). No session, no till shown: the roster compiled into the page is not used, for the reason given in `os-src/cdos-till.jsx`. Not built, drawn in the design file: on a break, at another branch, the amber and grey dots, and "Add someone to today"; the desk has no record for any of them. The list is as fresh as the desk's last read of the tills. Tests: one more in `tests/e2e/desk-menu.spec.ts`. No server change.
- **The rate badge is the control (not reviewed, CD-322, first part).** On `feat/rate-badge`, based on `staging`. Built to the tenant bar in the design file. The HOURLY badge beside the ticker was a label. It is now a button: it rolls quietly between how rates update (HOURLY, or LOCKED) and what the ticker is showing (SPOT RATE), about seven seconds on the first and three on the second, and stays still under reduced motion. A click opens "Rates on this desk": what the ticker shows, how rates update, and Open Pricing & Rates for margins. Only what the desk codes today is offered. Updates has two choices, hourly from the Rate Board or hold at the last pull, and the second is the same branch rates lock the session menu already had (`PUT /api/rates/lock`, owner and managers only); everyone else sees the state and a line saying who can change it. Left out, each drawn in the design file, because the desk does not do it yet: showing our own sell or buy rate on the ticker (the ticker reads the board's mid rate only, and a priced rate on a bar is not something to draw without the board's own pricing behind it), lock for a busy hour (there is no timed unlock), and the provider with its last pull time (the browser is not told it). Tests: `tests/e2e/rate-badge.spec.ts` (two). No server change, no migration, no new API.
- **Desk layout, kept for each person (not reviewed, CD-321).** On `feat/desk-layout`, based on `staging`. Built to the menubar, tenant bar and app bar in the design file and to Desk layout in the Settings design. Three choices: Dock (Top as before, Left as a rail beside the desktop with the icon over the name, Bottom under the desktop), Rate ticker (Off, Half as before, Full length in place of the logo slot and shop name) and Text size (Standard, Large at 1.09, Larger at 1.18; the bars keep their height). Two switches: fold the CurrencyDesk logo to its mark, and show my till beside the clock (it shows only when the second bar is not saying it: ticker at full length, or More room on). Where it is kept: the person's own profile inside the shop's settings, `settings.staff[name].desk`, read by one function, `window.CDOS.deskLayoutOf`, which falls back to the old look for anything it does not know. So it follows the person to any till, two people on one computer each get their own, and there is no new storage key and no server change. More room is not kept; it lasts until the desk is left. Where it is set: three rows in the desk menu under the CurrencyDesk mark that drop open one at a time and say what is set, and a new Desk layout section in Settings that everyone can open (`DeskLayoutPanel` in `os-src/cdos-settings.jsx`). Both write the same place, so they always agree. How it is drawn: classes on `#os` (`apps-left`, `apps-bottom`, `no-ticker`, `tick-full`, `bars-off`, `no-till-chip`, `ts-on` with `--ts`), all inside a 431 px and wider rule, so a phone ignores it. With the dock on the left the shell measures where the desktop starts, and every open window refits when the layout changes. Not built: "what the ticker shows" (spot, we sell, we buy) is the rate badge card (CD-322); Settings links to the shop's existing Ticker tape instead. The till beside the clock is a label, not a switch. Text size scales the bars, menus, Home, the tray and search; app windows keep their own sizes. Tests: `tests/e2e/desk-layout.spec.ts` (four). No server change, no migration, no new API.
- **The CurrencyDesk mark is a button, and under it the desk menu (not reviewed, CD-320).** On `feat/desk-brand-menu`, based on `staging`. Built to the menubar and power menu in the design file. The brand in `#menubar` was a div that toggled More room on a click. It is now a button: the full CURRENCYDESK OS wordmark shows for about four seconds after the desk appears, then folds into the mark; a click opens it back up with the desk menu, and closing the menu folds it again. The desk menu (`[data-desk-menu]`): the shop with the place and till, Home (clears the desk to Home), the App Store (opens the store and the dock's edit mode; reads "Done arranging" while that is on) and More room (the same `chromeCollapsed` the logo click used to toggle; it says on or off). Dock position, rate ticker length and text size are drawn in the same menu and are the next card (CD-321). The right edge rail (App Store and ID on the app row, desktop only) is removed: the App Store is under the mark and ID is on the tools bar. A phone never drew the rail or the brand and is unchanged. The power menu now starts with who you are and where you are (`[data-power-who]`: name, role, place, till). Not built: the dock still lists Cash drawer, the assistant and Settings (taking them off a desktop dock changes how many browser specs reach those apps, so it is its own change); the shop row in the menu does not open a list of tills. Tests: `tests/e2e/desk-menu.spec.ts` (three). No server change, no migration, no new API.
- **Home is the first thing after sign-in on a desktop (not reviewed, CD-92).** On `feat/desk-home-landing`, based on `staging`. Built to the main screen in the design file. `enterDesktop` in `os-src/cdos-os.jsx` used to open the Ledger (Rates on a basic plan) with the desktop, so Home was only seen by someone who closed every window. Now a desktop (wider than 430 px) lands on Home with no window open, and the apps are one click away on the dock. A phone has no Home yet (CD-95) and still opens the Ledger. A reload comes back through the same landing. On the first landing of the day, once Home's cards have settled, the Compliance menu under the triangle opens itself for five seconds when something is flagged, then tucks away; it stays if the pointer is on it, and leaving Home first cancels it. There is no setting for what opens at sign-in: the design file has none, and Desk layout (not built yet) is where one would go if it is wanted. The browser specs were written against a desk that opened the Ledger. The sign-in helper in `tests/e2e/fixtures.ts` now waits for Home or a window and, on Home, opens the Ledger from the dock the way a teller does; a spec about the landing asks it to stay (`landOnDesktop(page, { stayOnHome: true })`). No spec's assertions were changed for this. Tests: `tests/e2e/desk-home.spec.ts` (nine: the new one checks a desktop lands on Home with no window and a phone still opens the Ledger). The whole browser suite was run against local Postgres before the PR. No server change, no migration, no new API.
- **Home on the desk, third part: the morning intro, the bell and its tray (not reviewed, CD-92 and CD-94).** On `feat/desk-home-intro-tray`, based on `staging`. Built to the Home part and the bell in the design file. The first time Home shows in a day for a person it plays the morning intro: the date, the greeting large in Instrument Serif, one line on what is waiting, then it lifts away and the cards are dealt (about 2.6 s, Head of Design's timing on CD-92; later showings go straight to the cards). Only opacity and transform move, the intro takes no clicks, and reduced motion skips it. The top bar now has two signals with a line between them: the triangle is compliance, as before, and a bell is everything else. The bell carries an amber count and swings once when something new lands. Its tray (`TodayBell` in `os-src/cdos-os.jsx`) lists the routine cards Home shows: a row opens in place with what it is, its facts where the record has them, and one way in; "Remind me" puts it off until later today (three hours) or tomorrow; put-off rows stay in the list, greyed, with when they come back; the foot has "Show as cards" (clears the desk to Home) and "Restore skipped". One list, two views: what is put off in the tray is put off on Home, and the other way round. The put-off list moved from Home into the shell (`cdos_home_skipped` in `sessionStorage`, per person, per desk date, per computer, not synced). Compliance cannot be put off, as the design file says: reports to file, rule settings, structuring watch, ID needed and IDs lapsing this week have no Skip and are not on the bell. The second part let structuring and ID cards be skipped; that is corrected here. Not built: the tray's quick decisions and sign-off with a PIN (the desk has no guided step for any of them yet), done rows, the cards flying into the bell, and Compliance opening itself for five seconds on first landing (it needs Home to be the first thing after sign-in, which is the next part). Tests: `tests/e2e/desk-home.spec.ts` (eight). No server change, no migration, no new API.
- **Home on the desk, second part: a card for each record, Skip for today, the footer (not reviewed, CD-92).** On `feat/desk-home-cards`, based on `staging`. Built to the Home part of the design file. The first part drew one card per count ("3 reports to file"). Now each record that needs someone gets its own card, built by one plain function, `buildHomeCards` in `os-src/cdos-os.jsx`, from what the shell already holds: one card for each report waiting to be filed (it opens that report's filing worksheet), one for the rule settings the desk breaks, one for each customer on structuring watch, one for each customer whose deals need ID on file (it opens their file), one for client IDs that lapse within seven days of the desk's date, one for each cheque returned in the last seven days, and the closed-day and locked-rates cards. A card shows only when the person can open the app it leads to. Each card that is not a filing or a rule has "Skip for today"; the footer says how many are skipped with Undo, and "Skip all for today" when more than one can be skipped. Skips are kept in `sessionStorage` under the person and the desk's date (`cdos_home_skipped`), so they are per computer, they do not sync to the shop's saved state, and the next day or the next person starts with everything showing. The first time Home shows in a day the greeting arrives first and the cards are dealt after it. Not built, each drawn in the design file, because the desk holds no record to build it from and a sample card is not allowed: float running low, a till count to sign off, a stale rate board, registration renewal, replies to rate alerts, and working a card through its steps and signing it off from Home. The design's footer button reads "Dismiss all"; here it reads "Skip all for today" because that is what it does, and a filing cannot be skipped. Tests: `tests/e2e/desk-home.spec.ts` (six: the two new ones skip a real locked-rates card, reload, undo it, and hand the card builder records to check which cards come back and that a filing cannot be skipped). No server change, no migration, no new API.
- **Desk tools, third part: Search (not reviewed, CD-315).** On `feat/desk-search`, based on `staging`. Built to the search in the design file. The tools bar has a Search button, and Ctrl K or Cmd K opens the same box from anywhere on the desk: one field, three scopes (All, Customers, Deals), a list on the left and a preview on the right, with the arrow keys, Tab, Enter and Escape. It finds apps on the person's dock, three actions (New deal, Add a verified contact, Lock the desk), customers by name, and deals. Deals are read with the Ledger's own search (`window.CDOS.makeSearch`) over the same rows the Ledger shows this session, so "payout usd", "fee > 50" and "today" read the same in both, and the box shows how it read the words. Deals show only when the person's dock has the Ledger, customers only when it has Clients. The summary row counts the deals and opens the Ledger with the same words (`searchSignal`, a new prop on `Ledger`). It does not add the deals up: a total across currencies is the ledger's to give. Not done, each from the design file: "Needs attention", totals by teller and by kind, and recent customers before anything is typed. Browser only. No server change, no migration, no money figure computed. `tests/e2e/desk-search.spec.ts` is new, 4 tests.
- **Desk tools, second part: the grip moves the bar to an edge (not reviewed, CD-315).** On `feat/desk-tools-move`, based on `staging`. The bar has the design's grip. Drag it and let go, and the bar docks to the nearest edge of the desk: bottom (the default), top, left or right, upright on the sides. Where it sits is kept in `sessionStorage` (`cdos_tools_dock`) for that tab, like the fold. The folded dot sits where the bar was docked. Not done, each from the design file: deals on hold in the bar (CD-317), search, the till pop-up with its actions, and dragging the folded dot. Browser only. `tests/e2e/desk-tools.spec.ts` has one more test, 6 in all.
- **Switching and handing over start with your own PIN (not reviewed, CD-310).** On `feat/switch-own-pin-first`, based on `staging`. The account menu listed every person to anyone standing at an open desk, and the session menu's Switch operator opened the hand-over list the same way. Now both ask the signed-in person for their own PIN first ("Step 1 of 2 · your PIN", checked by `POST /api/staff/pin/verify`), then show the people, then ask the next person's PIN ("Step 2 of 2"), which is still `POST /api/auth/switch`. In the account menu the row is "Switch person"; the list shows after the PIN and is hidden again when the menu closes. The lock screen's Switch person skips the first step, because the person who locked the desk is not there. A person with no PIN on the server cannot start a switch until they set one in Settings, My account; the keypad says so. The owner's `pinOnSwitch` flag does not turn the first step off, the same as the second. Browser only. No server change, no migration. Three specs follow the new first step: `require-pin-screen`, `staff-switch-seam`, `staging-pin-reset`.
- **Home on the desk, first part: the greeting and "Everything on the desk" (not reviewed, CD-92).** On `feat/desk-home`, based on `staging`. Built to the Home part of the design file. With no window showing, the desktop shows the date in the desk's time zone, "Good morning, (name)" with the role, a line that says whose view it is ("Everything on the desk" for the owner, "What a (role) handles" for everyone else, then the place), and one card for each thing that needs someone, four to a page. Every card comes from something the desk already counts, the same numbers as the alert bell: reports to file (`openObligations`), rule gaps (`jurisdictionViolations`), structuring watch and ID gaps (`computeAlerts`), a closed day, and locked rates. Nothing is a sample. A card shows only when the person's dock and plan have the app it opens. With nothing open it says "Nothing needs you right now." Home is hidden while any window is showing, and at 430 px and under (the phone's home is CD-95). The shell now loads Instrument Serif beside Archivo and Space Mono, for the greeting only. The card range reads "1 to 4 of 10", not with a dash, to keep the dash count. Not done, each from the design file: the ten guided cards with their in-card steps (CD-89), Skip for today, done cards, the opening animation, and Home as the first thing after sign-in (a window still opens first). Browser only. No server change, no migration, no money figure. `tests/e2e/desk-home.spec.ts` is new, 4 tests.
- **The top of a desktop is for alerts, the clock and who is signed in (not reviewed, CD-313, second part).** On `feat/top-bar-notifications-only`, based on `staging`. The design file keeps the top bar for notifications. At 431 px and wider, New transaction, Calculator, the rates lock and Settings are no longer drawn in the top bar (`.mb-op-tool`). A deal and the calculator start from the tools bar; Settings and Lock rates are rows in the session menu, as they already were, and Settings is in the app row. At 430 px and under, where there is no tools bar, the four buttons stay. The specs that find New transaction by name and take the first match now land on the Ledger's own button and pass unchanged, run against a real PostgreSQL: `idv-counter`, `quote-truth`, `foreign-desk-seam`, `serbia-pack-seam`, `reporting-seam`, `phone-new-transaction`, `phone-bottom-bar`. `rates-app.spec.ts` now locks from the session menu, the same toggle. The tools bar's New deal button keeps the name "New deal" when the day is closed and says why in its hover text; its spec failed after a spec that left the day closed, and now holds either way. Not done: the design's notification bell (nothing is behind it yet). Browser only. No server change, no migration.
- **Changing location is a sign-out that says so first (not reviewed, CD-314).** On `feat/change-location-signs-out`, based on `staging`. There is no location switch on the desk (the Branch and Access Model in `os-src/cdos-os.jsx`), and nothing told an owner so. Settings, My account now has a "Signed in at" row with the place and the till in the top bar's words. A person who may sign in at more than one location (the owner, or anyone whose employee record lists more than one) gets "Change location…", which opens a pop-up: "You will be signed out". Sign out calls the desk's own `logout`, which ends the server session. Stay here, Escape and a click outside leave the session alone. A person with one location sees a line that says so and no button. Browser only. No server change, no migration. `tests/e2e/change-location.spec.ts` is new, 2 tests. Note for the next change to `os-src/cdos-settings.jsx`: `server/tests/dash-ratchet.test.ts` pins the "Desk name" line between index 1963 and 2135, and it is now at 2116, so the pop-up component sits at the end of the file to stay under it.
- **Top bar as designed, first part: logo slot, station line, edge fades (not reviewed, CD-313).** On `feat/top-bar-as-designed`, based on `staging`. Built to the main screen in the design file. The shop's logo slot is 46 by 40, as tall as the CurrencyDesk mark, solid, and with no logo set it is the building icon alone; the words "Your logo" are gone. The station line says the place quietly and the till in bold. The rate ticker and the app row share one short fade at the right edge (solid until 46 px from the end, 40 percent at 16 px); on the app row it ends where the two buttons at the right of that row begin. Not done: taking New transaction, Calculator, rates lock and Settings off the top bar. Seven browser specs find New transaction by its name and take the first match, which is the top bar's button, and `rates-app.spec.ts` tests the top bar's rates lock, so that change needs those specs moved first and is its own PR. The notification bell in the design has nothing behind it yet and is not drawn. Browser only. No server change, no migration. `tests/e2e/top-bar.spec.ts` is new, 2 tests; `phone-bottom-bar.spec.ts` no longer expects the words "Your logo".
- **Desk tools: the floating bar that folds to a dot, first part (not reviewed, CD-315).** On `feat/desk-tools-bar`, based on `staging`. Built to the main screen in the design file (Sol, 10 Dec: the design file leads and the build should look like it). A bar floats at the bottom centre of the desktop, over the windows and under the lock screen and pop-ups. It holds New deal (the coded New transaction, same `quickNewDeal` as the top bar, same day-closed rule), Add a verified contact, Cash drawer, Calculator and Ask the desk. Cash drawer and Ask the desk show only when the person's dock and plan allow that app. The x folds it to a dot and the dot opens it. A fold the person asked for is kept in `sessionStorage` (`cdos_tools_folded`) for that tab; left alone for twelve seconds the bar folds itself, and that fold is not kept. It is not in `localStorage` because `cdos_` keys there are saved to the shop's state. Hidden at 430 px and under, where the phone bar is. Not done, each from the design file: deals on hold in the bar (CD-317), search, the till pop-up with its actions (the button opens the Cash Drawer), moving the bar and docking it upright, and taking New transaction, Calculator, rates lock and Settings off the top bar (CD-313), so New transaction is in two places for now. Browser only. No server change, no migration, no money figure. `tests/e2e/desk-tools.spec.ts` is new, 5 tests.
- **Lock desk: frosted glass, an Unlock button, and a PIN the server checks (not reviewed, CD-309).** On `feat/lock-desk-frosted`, based on `staging`. Before the change `LockDesk` in `os-src/cdos-signin.jsx` counted four digits and opened on a timer, with no call to the server, so any four digits opened a locked desk; a reload removed the lock, because it was a plain React state; and "Switch operator" on the lock screen cleared the lock before opening the hand-over, so "Keep the desk with me" opened the desk with no PIN. Now the lock screen is the desk behind frosted glass with the desk clock, "Desk locked", the person and their role, a green Unlock button, "Not (name)? Switch person" and Sign out. Unlock opens the shared `PinPrompt`, which asks `POST /api/staff/pin/verify` for the signed-in person, and only a 200 opens the desk. Cancel returns to the lock screen. The lock is kept in `sessionStorage` (`cdos_desk_locked`), beside the sign-in marker, under the name of the person who set it, so a reload in that tab comes back locked and nobody else inherits it; sign out and a completed switch clear it. It is not in `localStorage` because every `cdos_` key there is saved to the shop's state and handed to other computers. A new tab opens unlocked. Switch person opens the hand-over on top and leaves the lock set. Not done: the server does not know a desk is locked, so someone with developer tools can still clear the lock in the browser (CD-319). The take-over flow with the count pop-up is CD-311. The lock screen uses the sign-in screen's own type and green; the mock's serif clock is not loaded by the app and was not added. Browser only. No server change, no migration, no money figure. `tests/e2e/desk-lock.spec.ts` is new: 3 tests, all 3 fail on the code before the change.
- **Desktop windows open large, and can always be moved and resized (not reviewed).** On `fix/desktop-window-sizing`, based on `staging`. Measured on the live build of 26 Nov before the change: on a 1920 by 1080 screen the Ledger opened over 35% of the desk and Clients over 24%; a window dragged past the bottom right corner left the desk whole and opening the app again did not bring it back; the left edge dragged past the desk's left side grew the window to the right; there was no handle on the top edge or the top corners; a window tiled to the left half was no longer half after the browser changed size; a full-size window could not be moved; and the stylesheet's `.win.dragging` and `.win.resizing` rules were never applied because nothing set those classes. Now (`os-src/cdos-os.jsx`, one block of geometry rules above `Win`): a window opens at about 86% of the desk's width and 90% of its height, never smaller than its own size would have fitted, capped at 1680 by 1000, and the calculator and the assistant keep their own size (`openBox`); each new window takes the first free step down and right, so every window behind keeps a top and a left edge to click; a window may hang over the left, right or bottom edge but its title bar stays on the desk with 96 px of it in view (`reachBox`); all four edges and all four corners resize, the opposite edge does not move, and a handle stops at the desk's edge and at 320 by 240 (`resizeBox`); a tiled window remembers its tile and keeps it when the browser changes size, until it is moved or resized by hand; a full-size window pulled by its bar comes off full size and follows the pointer. A drag or a resize paints the window straight to the DOM and tells React once, on release, so the desk does not re-render on every pointer move; the pointer is captured and `body.win-busy` turns off pointer events on every window body and iframe, so an embedded page cannot swallow the drag; the bar and the handles set `touch-action: none` for a finger or a pen. Phone layout is unchanged (a desk 430 px wide or less still fills). One screen needed a change to suit the larger window: the Clients grid packed four cards across at 1238 px and cut each name to a letter beside its ID badge, so a card is now at least 340 px wide, not 268 (`os-src/cdos-clients.jsx`), which is three across at that width and the same two across as before at the old 760. `tests/e2e/desktop-windows.spec.ts` drives all of it; 12 of its 13 tests fail on the code before this change. Known and left alone: for the first third of a second a window scales in and is drawn slightly inside its stored box, so a press on its very top edge in that moment misses it.
- **Persona ID check at the counter, UI half (draft, PR 2b).** Stacked on PR 2a at `c72b0407`. A teller starts a check from a staged deal. The customer sees the notice and the unticked face-match consent on the counter device, including the United States and "Your ID details are kept for at least 5 years because the law requires it." No thanks goes to in person. Quebec, and a branch with no province, offer only in person, including a start that sends no tier. The client file shows the server line: "ID checked [date], [method]", and in sandbox also "Check passed (test)". A returning client reads "Returning client, ID checked [original date], [original method]". A past expiry reads "Expired [date]". The number shows the last 4. Reveal is the 2a roles, with a reason from the list, and the audit list. Returning client says "No photo on file" when there is no crop, and still runs. The small photo from the ID is shown only while the shop keeps it and the retention date has not passed. Settings has the per-shop off switch. In person with no number key shows "ID number storage is not set up for this shop yet." ID on file means the latest qualifying record stores the last 4, the number is not flagged unavailable, the document is not expired, and the check is under 5 years. A check older than 5 years that still has the last 4 reads "This check is too old. A new ID check is needed." and does not say the file has no number. A returning client counts only through an original record that meets the same test. A missing or unreadable original is not on file. A returning record under sanctions review is not on file through that original. A typed ID counts only when the server has an in-person record: an accepted government photo ID, the full number stored, the issuer and country, the staff member who saw it, the date, this shop, under 5 years, and an expiry that has not passed. The line is "ID seen in person by [the staff member's name], [type], expires [date], checked [date]". A typed ID missing the staff member or the date reads "ID typed by hand, not checked". Record the ID and Fix ID open the document sheet (type, number, and expiry). Check ID is the separate check. That prompt does not block a deal. Papers typed by hand, with no check record at all, read only "ID typed by hand, not checked" on the file, the list, the deal, the suggestion chip, the transfer sender line, the posted row, and the deal nudge. At 5,000 that row in Before you post is grey, with no tick, and the kicker does not say Ready. The papers gate is unchanged, so the deal still posts. That file uses only that sentence, and it does not say the ID is on file or verified. A declined, under-review, or too-old check shows that state, not the typed-by-hand sentence. A passed scan and selfie on this shop reads "ID verified, scan and selfie" and the check date, in neutral ink on the chip token, on the file, the deal, the roster, and the register. A test pass reads "ID verified, scan and selfie (test), [date]". The detail line stays "Not a guarantee of identity". That sentence does not show while a check is pending, after a failure, or for a check from another shop. It does not use the green success token. The typed-by-hand badge stays the grey mute chip, with an alert icon and different text, including on the deal at 390. The nudge title stays that sentence and the body says "Check the ID to confirm these details." The document type under Typed ID is ink, not the danger colour. Until the server standing has loaded, the desk says Checking ID and does not treat typed papers as ID on file. A check that does not finish says to try again or to check the ID in person. A PEP review stays editable so a compliance officer can close it. The answer log does not. Expired, declined, under review, pending, and incomplete show the gap and never say "ID checked". The header chip, Where they are, the deal customer card, the bell, the dashboard, the ledger, reports, transfers, compliance flags, and the client list Needs attention count all read that server standing. Tellers do not see ID, selfie and database. Returning client appears only when this shop holds a full check. The default check is the large button. The other checks sit under More options. The returning-client PEP question is "Is this person, or a family member or close associate, a politically exposed person or the head of an international organization?" with Yes, No, and Not asked. Each answer is appended with the date and the staff member, and the log refuses an update or a delete. A Yes opens a compliance review and does not hold the deal. Consent is `consent-v0.3.9-draft`. The crop sentence names the 5 year keep. The save sends the copy the customer saw, and a mismatch is 409 with nothing stored. The one-time link is https on a Persona host, checked again before the page renders it. Notice links are https only. The small photo on a passed check is "Photo from ID, for comparison by eye". Sandbox only. No billing. Persona 30-day redaction policy (images, selfies, facial geometry, including Accounts) must be on before any real customer check. CD-219, addendum 4.4.

- **Persona ID check record, server half (draft, PR 2a).** On `cursor/persona-pr2a-server-c6f8`, based on `staging`. Tiers follow Compliance: 1 in person, 2 returning client, 3 ID and selfie, 4 ID, selfie and database. The old words quick, verify, and plus still post as 2, 3, and 4. This PR records in person and ID and selfie. Tier 4 reports the database step off and runs as ID and selfie. Returning client is a same-shop sanctions and PEP re-screen. It does not start Persona. A clear one is stored as returning_confirmed and reads "Returning client, ID checked [original date], [original method]". If there is no photo it says "No photo on file" and still runs. A past expiry is stored and is never a pass. The read says Expired and that date. The face crop is on by default, one 96 by 96 PNG from the portrait on the ID document photo (not the selfie). It is kept only when that inquiry's consent showed it, the shop switch is still on, and the check passed. A declined, failed, or expired check stores none. It is kept 5 years and hidden after that. A per-shop switch turns it off. No automatic face match. No full ID image and no selfie is stored. The document number and the crop use HKDF-SHA256 subkeys of `ID_NUMBER_KEY`, with the purpose, tenant, and record id bound as additional data, a new 96-bit nonce, and `key_version` 1. Decrypt tries the current key, then `ID_NUMBER_KEY_PREVIOUS`. The fixed dev key is only when `NODE_ENV` is exactly `test` and `RENDER_EXTERNAL_HOSTNAME` is empty. A Persona check with a missing key still stores the check, without the number or the crop. The client read returns the last 4 only. The checks list uses the same client lookup as the status read, including the ledger connection when that is where the file lives. A client with no check gets an empty list. Reveal is a separate POST for supervisor, branch manager, compliance officer, and administrator, with a reason, and the audit row is written in the same transaction. Quebec, and a branch with no province, are counter only, including a start that sends no tier (treated as tier 3 for that gate). Consent is stored before the one-time link, and the inquiry must belong to that tenant, shop, and client. The desk sends quick as 2, verify as 3, and plus as 4, and still sends the PEP answer for quick and verify. Each check record is kept 5 years (`retain_until`). A delete is allowed only after that date. Clearing the face crop columns is allowed only after `face_crop_retained_until`. Other updates, and truncates, stay blocked. In person with no `ID_NUMBER_KEY` answers 503 "ID number storage is not set up for this shop yet." Sandbox keys only. Persona 30-day redaction policy (images, selfies, facial geometry, including Accounts) must be on before any real customer check. CD-219, addendum 4.4.

- **In-house sanctions lists and name matching (draft, CD-217).** Official lists are fetched daily and stored as versioned snapshots (source URL, fetch time, SHA-256, parsed names, a diff of entry keys). A failed fetch keeps the last good list and raises `sanctions_ops_flags.alert`. It does not empty a list. Sources, checked live on 15 Nov 2026, are in `docs/SANCTIONS_LISTS.md`: Global Affairs Canada consolidated autonomous sanctions XML, the Security Council consolidated XML, and the Public Safety Canada listed-entities page (parsed, and rejected if the headings change). Name matching folds case, accents, punctuation, word order, a small transliteration set, and aliases on the list. A missing middle name and a one-edit token still score at or above the placeholder. A date of birth rules a name out only when a full day conflicts with every listed day and every alternative year. The score threshold is 0.92 in code as a placeholder. It is not a Compliance Officer sign-off. Snapshots become good only after every entry batch commits in the same transaction. A redirect off the official HTTPS hosts fails closed, except the Security Council file on `unsolprodfiles.blob.core.windows.net` under `/publiclegacyxmlfiles/EN/`. A list over 12,000,000 bytes, or a drop of more than 10 percent of the rows, also fails closed and keeps the last good snapshot. Migration 075 (074 is PR 722). A possible or confirmed match holds the deal on the server. The teller sees only "This needs review. Your compliance officer will review this." Only the shop's named compliance officer can clear or confirm. When nobody is named, nobody can decide, holds stay held, and the prompt is "Name your compliance officer. Every MSB must have one." The owner may name themselves in Settings and then decide. A teller, a supervisor, an auditor, and a branch manager cannot. Decisions are append-only and kept for 5 years. A confirmed match stays held, and the desk opens a task to file a listed person or entity property report with FINTRAC and to disclose to the RCMP and CSIS. It records when that task was done and by whom. It does not file the report. While the score is not signed off, the desk says "Not screened". A missing list, or a good list older than 24 hours, is recorded as not screened. Returning client (tier 2, and the old word quick) and ID and selfie (tier 3, and the old word verify) record the client's own PEP answer and the date, labelled as the client's own answer. In person is tier 1. ID, selfie and database is tier 4 (the old word plus) and does not record a PEP answer on this route. No vendor is called. STR and LCTR filing is unchanged.

- **Sign-up / Onboarding v2.1, the page (CD-206, 16 Nov; draft on the corrected server stack #727, not release acceptance).** `/onboarding` now serves the v2.1 page (`web/signup.html`), built by `scripts/build-signup.mjs` from Sol's frozen prototype copied unchanged into `design/onboarding/signup-v2.1/` (provenance there) and `design/onboarding/signup-v2.1-bridge.js`, the real-server bridge behind the prototype's own `window.__cdOnb` contract. Every change to the prototype is an asserted patch: demo server, review rail and stand-in data removed; the typed ID asks `GET …/state` (shop name only); real WebAuthn (passkey hidden where the device has no platform authenticator), Google/Microsoft in the provider's own window (`/onboarding/sso` returns code and state to the opener; set `SSO_REDIRECT_URI=<origin>/onboarding/sso`) with the official marks; password, code, PIN, per-screen `PUT …/answers`, resume (`GET …/resume` now says whether `lastStep` was finished, `saved`), `confirm`, server-computed prices (`GET /api/onboarding/prices` list price, `GET …/:id/prices` for this desk's own shop count; no client quantity), Stripe's Payment Element in place of the prototype's card inputs (no card number reaches our page), `confirmSetup` then `POST …/open` polled until Stripe's webhook has opened the desk, and Day 1 drawn over the real `/app` Home. Nothing about the shop or its people is kept in the browser; the typed ID is kept in the tab only. The agreement shown is checked at build time against `SERVICE_AGREEMENT_SOURCE_HASH`. The prototype's phone tap-target rule lost to inline styles on the count's two tabs (40px); the build enforces 44px. axe (WCAG 2 A/AA) is clean on every state at desktop and phone after adding the page language and names for the PIN keypad's clear key and the team rows' remove buttons. Older invitations that carry a setup reference keep the older page at `/onboarding/<reference>`; the v2.1 "You're in" email and Early Access's "Start building your desk" now open `/onboarding` with no token (the reference door refuses v2.1 reservations since #724, which had left those links dead). Test-only: `SIGNUP_TEST_SEED=1` (never production or staging) lets `/onboarding?step=<state>` open a state with the prototype's review data for `capture.cjs`; the seam entry can open an in-memory mailbox (`CD_TEST_MAILBOX=1`, `email-test-mailbox.ts`) so the browser suite reads sign-up codes a real server never logs. Not done here (open pack requirements, tracked on CD-206): the backup card is not shown, because its purpose ("if a payment fails, it keeps the desk open") needs subscription billing that does not exist yet (no subscription is created at the first posted exchange; Q10 cadence open), and collecting a card nothing uses would mislead; it needs a second SetupIntent on the same customer plus dunning fallback; first-exchange billing/subscription, posting the vault count to the ledger (needs CTO decision on PIN), staff invitations at activation, SAM opt-in evidence, the visible sound switch, real screen recordings for the tour, and real Stripe test-mode and Google/Microsoft runs (no keys on the build machine).

- **CD-206 Astra server corrections (15 November; draft stack, not release acceptance).** Signup credentials use pinned Argon2id; proof/reissue, answers, payment and activation serialize on the account; v2.1 reservations refuse legacy bypasses. Signup alone uses a bounded Stripe client; unrelated billing settings are restored. Prices are CAD minor units and location count comes from saved answers. Migration 079 preserves explicit every-exchange ID policy, including pack-currency conversion; 080 retains append-only desk and plan agreement records. A synthetic Canadian owner reaches the real tenant API with scoped permissions, correct address/officer/currencies and pack version. Counts are retained as pending setup data, **not posted opening balances**. Staff invitations/no-email access, first-deal billing, additional shops, SAM opt-in evidence, known-device/expired-session recovery and the entire v2.1 UI/Day 1/tour remain incomplete. Sign-in owns known-device implementation. No browser/provider/Stripe-testmode acceptance or CTO approval is claimed. Earlier PR descriptions below describe their original candidate, superseded by these corrections.

- **Sign-up / Onboarding v2.1, PR 6 of 8: confirm, plan, pay, inside (in review; protected surface: money (Stripe), sessions, migration 078; CTO review before release).** On `feat/signup-v2-1-06-open`, stacked on PR 5a. `POST /api/onboarding/:id/confirm { signed, name }` (needs the PIN) stores the declaration's time, signature, version and a SHA-256 of the answers; any later answer clears it (`onboarding/signup-open.ts`, migration 078). `POST …/plan { plan, term, extras, agreed }` (plans per location in CAD: 750 / 599 / 299, annual 10% off, integer arithmetic, $0 today) creates a Stripe customer and a **SetupIntent only** (nothing is charged) and returns its client secret; 503 when Stripe is not configured, 502 if Stripe cannot be reached. The existing signed, de-duplicated `POST /api/billing/webhook` now handles `setup_intent.succeeded` carrying `currencydesk_signup_enquiry`: still verified and still signed, it creates the desk with the same `provisionDesk` (address from the reservation's workspace), copies the PIN hash and the CurrencyDesk ID to the owner's staff row, maps the Stripe customer to the tenant, moves `verified → active`, closes the application and records `signup.completed`; a replayed event opens nothing. A failed card never reaches it, so the account stays verified and nothing is created. `POST …/open` on the enrolment session answers 202 until then, and afterwards sets the desk session cookie and revokes the enrolment session (no second sign-in). The dedicated signup Stripe client has a 15 s timeout; unrelated billing keeps its existing settings. Known gaps: a passkey or Google/Microsoft owner's staff row gets an unusable random password, so signing in again needs the Sign-in pack to read `signup_credentials`; provisioning's cross-application race is CD-156 (go-live blocker); staff invite emails at opening are not sent.
- **Sign-up / Onboarding v2.1, PR 5a of 8: chapters 2 to 4 on the server (in review).** On `feat/signup-v2-1-05-chapters`, stacked on PR 4. `PUT /api/onboarding/:id/answers { step, answers }` on the enrolment session, verified accounts only: each screen (named as the prototype's states, `08-shop-name` … `22-confirm`) saves only its own fields, under the design's names that `onboarding/provision.ts` already reads, parsed at the edge (`onboarding/signup-answers.ts`: team members with or without email and the prototype's six roles; vault counts as decimal strings by denomination or total, never floats; ID line as whole numbers). No password, PIN, code or card field is in any list. The screen becomes `signup_accounts.last_step`. `GET …/resume` gives `lastStep` (the PIN screen when no PIN is set), the answers (allow-listed, so an older page's leftover secrets never come back), seeded blanks from the application (shop name, MSB number), the owner's details and the pack. The pack (`onboarding/signup-pack.ts`) is everything country-shaped: regulator, registration label/placeholder/hint, home and billing currency, the ID line (Canada: legal 3,000, recommended 1,000 CAD, and FINTRAC's four law rows; other packs report `null` until Compliance confirms) and the address format. The words waiting on Compliance (build doc §12) are in one config object there. **The v2.1 page itself is not built yet**: `/onboarding` still serves the older page.
- **Sign-up / Onboarding v2.1, PR 4 of 8: the counter PIN (in review; migration 077, CTO).** On `feat/signup-v2-1-04-pin`, stacked on PR 3. `POST /api/onboarding/:id/pin { pin, confirm }` on the enrolment session (401 without it; `routes/signup-desk.ts` `enrolledGuard`, which PR 5's answers reuse) for a verified account. Refused with 422: not four digits, four of the same, 1234 ("Not that one. 1234 is the first thing anyone tries."), a mismatch. Any other PIN is saved, hashed with `hashPin` on `signup_accounts.pin_hash` (migration 077), and answered with a strength (`easy` when the desk's `isWeakPin` flags it, `okay` for two distinct digits, else `strong`). Divergence for CTO: the desk's own PIN change refuses every `isWeakPin` PIN, so a sign-up PIN such as 1999 would be refused if typed again inside. `tests/pin-repeat-rule.test.ts` now names the sign-up writer and checks it runs `checkPin` first.
- **Sign-up / Onboarding v2.1, PR 3 of 8: the email code and the enrolment session (in review; protected surface: sessions and migration 076; CTO review before release).** On `feat/signup-v2-1-03-email-code`, stacked on PR 2. Saving any credential now sends a 6-digit code to the email on file (`onboarding/email-code.ts`; the shared `makeCode`/`hashCode`/`codeMatches`, 10 minutes, 5 tries, one active code, 3 sends per 15 minutes; only the SHA-256 is kept, on `signup_accounts`, migration 076). `POST /api/onboarding/:id/email/send` resends; `POST …/email/verify { code }` answers 401 wrong, 423 on the fifth wrong (the code is burnt), 410 expired, and passes only in the browser holding a candidate credential: in one transaction the code is spent by a guarded update, that candidate becomes the verified credential, every other candidate is deleted, the account moves `enrolling → verified`, and an enrolment session is issued (`enrolment_sessions`, SHA-256 of an httpOnly `cd_enrol` cookie, path `/api/onboarding`, 24 hours sliding, scoped to that reservation). With that session, `GET /api/onboarding/:id/state` adds the owner's name, masked email and mobile, country, account state and `lastStep`; without it, the shop's name only. Not built: the known-device cookie that skips the code for 30 days, and resuming with the credential after the session lapses (SIGNUP-LOGIC §6); no absolute end to the enrolment session (§14 Q7).
- **Sign-up / Onboarding v2.1, PR 2 of 8: "How will you sign in?" (in review; protected surface: auth and migration 075; CTO review before release).** On `feat/signup-v2-1-02-credential`, stacked on PR 1. Migration 075 adds `signup_accounts` (state `reserved → enrolling → verified → active`, guarded updates, `onboarding/signup-account.ts`), `signup_credentials` and `signup_challenges`. Four ways in, each saving a *candidate* credential tied by an httpOnly `cd_enrol_attempt` cookie (SHA-256 at rest) to the browser that saved it, and moving `reserved → enrolling`: a passkey (`@simplewebauthn/server` 14.0.3, pinned; ES256 + RS256, discoverable, UV required, attestation none, one-use five-minute challenge; RP ID and origins from `WEBAUTHN_RP_ID` / `WEBAUTHN_ORIGINS`, default `currencydeskos.com`), Google or Microsoft (OIDC code + PKCE, `openid email profile`, `prompt=select_account`, no `login_hint`; ID token RS256-checked against the provider's keys with timeouts; `email_verified` true and the email equal to the one applied with, NFC and case-insensitive, else 409 `email_mismatch` that never names the email; Microsoft also needs oid and tid; 503 when `GOOGLE_*` / `MICROSOFT_*` / `SSO_REDIRECT_URI` are unset), or a password (12+ characters, no composition rule, refused when it contains the shop name, "currency" or "password", refused when the breach range lists it; the range check times out at 3 s and an unchecked password is refused with 503, not accepted). Passwords are scrypt like every other password here (the pack says Argon2id; CTO to decide). Deviation from the pack, raised: the passkey's `user.name` is the CurrencyDesk ID and its display name the shop's, not the owner's email and name, because creation options are readable by anybody holding only the ID. Refused credentials count against the ID's 10-miss limit. Not yet: the email code that makes a candidate the owner's (PR 3).
- **Sign-up / Onboarding v2.1, PR 1 of 8: the CurrencyDesk ID is the identifier (in review; protected surface: identity; CTO review before release; Notion ticket "Sign-up / Onboarding v2.1: welcome to Day 1").** On `feat/signup-v2-1-01-id`, based on `staging`: `GET /api/onboarding/:id/state` with a CurrencyDesk ID (any case, hyphens and spaces optional, `normalizeCdIdInput`) answers only `{ valid, operatingName, state }`: the shop's name, and `active` once the application became a desk. No name, email, mobile or country before the email code (SIGNUP-LOGIC §2.1). This replaces the 14 Nov rule that a typed ID is never looked up. A setup reference still opens the older page, and a reference that exists always wins (the walkthrough's `CD-WALKTHRU` has the ID's shape once compacted). Misses count per ID and per connection: 10 in 15 minutes closes that ID or connection for 15 minutes, 429 distinct from 404 (`server/src/onboarding/cd-id-door.ts`, in memory, one instance). `POST /api/onboarding/resend-id { email }` is always 202, before any lookup, and sends the same ID only to the email on file, with a plain "Open my desk" button and no token; 3 per email and 10 per connection an hour. Support's `POST /api/admin/enquiries/:id/reissue-cd-id` (applications:write, before the desk opens) mints a new ID, the old one 404s at once, and the new one is emailed to the address on file. Events are `cd_id.resent` (email hashed) and `cd_id.reissued` (old and new as last four) in `audit_events` under the platform tenant; no migration. Refusals are logged with a reason code, the ID's last four and a hashed connection. The request log masks a CurrencyDesk ID in a URL to its last four (`maskCdIds`, `server/src/app.ts`). `sendEmail` now times out after 10 seconds and reports `failed`. Next: PR 2, the credential.
- **Early Access v2.1, the address check (in review, CD-178; first PR of the v2.1 build).** On `feat/workspace-availability`, based on `staging`: `GET /api/workspaces/:slug` says whether a shop address is free while the applicant types, with up to three free alternatives (`server/src/routes/workspaces.ts`). Taken means a desk uses it, a sign-up in progress holds it, or an application that was not declined asked for it; reserved words are never free. Sign-up and desk creation now share one reserved-word list and one address shape (`server/src/onboarding/reserved-slugs.ts`); they had drifted, so sign-up now also refuses `onboarding`, and both refuse `early-access`. The v2.1 build (Sol's build doc and prototype, 13 Nov) goes to the `staging` branch in this order: this check, the enquiry server (ID, waitlist, consent, SAM time), the emails, then the page at `/early-access` step by step, a staging fresh-shop journey that starts there, and finally `/signup` switching over.
- **Early Access v2.1 on the server: the ID, the waitlist, MSB number, place and invite (in review, CD-179, CD-181 to CD-183; protected surface: migration and identity).** On `feat/enquiries-v2-1`, based on `staging`: `POST /api/enquiries` takes the v2.1 page's application (`form: "early-access-v2.1"`, typed and strict in `server/src/enquiries/v21.ts`; kind `signup` for open sign-up), refuses an answer the form cannot give, normalises the MSB number to M plus 8 digits (`server/src/enquiries/msb.ts`), and decides the waitlist itself: outside Canada, or in Canada and not yet registered with FINTRAC. An accepted application gets a CurrencyDesk ID, `CD-` + four letters from the shop name (X-padded) + four characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ`, drawn by rejection sampling from a secure source and unique across applications and staff (`server/src/enquiries/cd-id.ts`, with `normalizeCdIdInput` for sign-up to reuse); a shop outside Canada gets its place in line for its country and an invite code. Migration 072 (not 069: open PRs #673 to #675 hold 069 to 071) adds `enquiries.cd_id` (unique), `waitlist_reason`, `invite_code` (unique), `place_in_line`. A waitlisted shop takes no charter number and no place in the founding count; an open sign-up takes neither. The SAM consent is kept out of the answers (its own record comes with the call-time PR). The call choice and the consent must agree, and the consent must be for the number given. The contact consent the growth caller dials on (`growth/calls.ts`) is recorded only when SAM may call: an applicant who chose "No call, thanks", and every waitlisted one, has none, so the caller refuses them. Per client address: 20 applications an hour (`ENQUIRY_IP_MAX`; the browser suite sets 1000 in `playwright.config.ts`); the consent evidence now stores the client's address, not the proxy's. The ID becomes the owner's sign-in in the sign-up build, which also widens the sign-in format check. The old page's flat answers still post until `/signup` switches over.
- **Early Access v2.1: accepted at once, and the two waitlist letters (in review, CD-181 to CD-183).** On `feat/enquiry-emails-v2-1`, stacked on `feat/enquiries-v2-1`: a v2.1 application from a Canadian shop registered with FINTRAC, or in progress, goes straight to Invited (Sol, 13 Nov) and gets A2 at once, with its CurrencyDesk ID on the card's plate (labelled as theirs, never as a sign-in), the setup link, and no line about how long anything takes; no A1. Somebody who chose "No call, thanks" gets no promise of a phone call. A waitlisted application lands On hold and gets one letter, once, from the application route (`moveTo`'s `mail` option): "Your address is held" (Canada, not registered: the address they reserved, FINTRAC's registration page, what FINTRAC asks for) or "Your place is held" (outside Canada: place in line for the country and the invite code, with no promise of a reward for passing it on, because nothing honours one yet). Holding somebody by hand still sends nothing. The old page and an open sign-up are reviewed with A1 as before; what an open sign-up hears is not decided. Both letters are in the communications catalogue, and the invitation is now marked automatic. The waitlist copy is a draft for Sol's approval; Compliance checks the FINTRAC list and "usually M followed by 8 digits".
- **Early Access v2.1, the page (in review, CD-177 to CD-183).** On `ui/early-access-v2-1`: the four-step application, the reveal and both waitlist endings at `/early-access`, ported from Sol's prototype export (markup, styles, keyframes and strings unchanged) with the real server wired in: the address check asks `GET /api/workspaces/:slug`; the application posts the v2.1 answers to `POST /api/enquiries`; the CurrencyDesk ID, the place in line and the invite code on screen are the ones the server issued, and the reveal waits for them (a failed send takes the applicant back to step 4 with a line saying so); `OPEN_SIGNUP` and `SAM_CALL` come from `GET /api/site/early-access`; "Start building your desk" opens `/onboarding/<reference>`. A clipped box never scrolls (focusing a field used to push the card and header off the screen). `/signup` keeps the old page. Not yet built: placing SAM's call, and the ID as a sign-in (the Why sheet already says "You sign in with it", so `/signup` must not switch until the sign-up pack lands).
- **Early Access v2.1, the SAM call (in review, CD-180, CD-181; protected surface: migration 073).** On `feat/enquiry-sam`: the SAM box's consent is kept as evidence in `enquiry_call_consents` (number, the exact sentence the page shows, address, Cloudflare country, browser; only ever inserted, a stop is another row), and consent to any other sentence is refused. "Call later" posts to `POST /api/enquiries/:reference/sam`, which moves the time into calling hours in the applicant's zone (weekdays 9:00 to 21:30, weekends 10:00 to 18:00, safe across clock changes) and keeps it on the application; the page shows the time kept. The caller (`growth/calls.ts`) refuses an applicant whose latest word is stop. Not built: a way for the applicant to say stop after applying (the table and the caller are ready for it), and placing SAM's call at the booked time.
- **Staging: a fresh shop starts at Early Access v2.1 (in review, CD-177 to CD-183; Sol, 13 Nov).** On `feat/staging-fresh-shop-v2-1`: "Start a fresh shop" on the staging sign-in page opens the website homepage with a one-time ticket and a staging email (Sol, 14 Nov: it should show the homepage first), and the whole journey runs from there: "Get early access" into the v2.1 page with the ticket, apply, You're in (accepted at once), "Start building your desk" into `/onboarding/<reference>` with the staging code chip, then the desk, which launches as a test shop. The server honours the ticket on the staging door only and once; a public post cannot mark itself, and a live host ignores it with a 400. Nothing is emailed and the founding count is untouched.
- **Early Access v2.1 behind every way in, and the staging journey fixed (14 Nov; Sol: "this needs to get fixed and pushed").** On `fix/early-access-staging-journey`: `/signup`, where every "Get early access" on the site leads, now serves v2.1, so the old eight-step page no longer appears. The staging start survives going back to the homepage: on a staging host the tab keeps the ticket and the staging address in `sessionStorage` and the address bar lets it go, a used ticket is remembered as spent so Back cannot bring it round, and live never reads one. The server spends a ticket only when the application is saved (a throttle no longer burns it, a failed save puts it back), and refuses any `@staging.invalid` address that comes without a ticket, so a staging test can never become a real application; after a refused ticket the page sends nothing more and points back to sign in. Every page of the staging journey, setup included, shows "Staging · Back to sign in" (Sol: "I should always be able to go back to that login page"); it redraws itself when a page rebuilds (setup does) and signs out on the way so `/login` shows the sign-in page. Copy and Share say they worked only when they did (the rule kept from PR #682, raised in review on CD-181). Before promotion past staging: the v2.1 page still carries noindex and `/early-access` as its canonical address, and its Why sheet says "You sign in with it", which is true only after the sign-up pack.
- **Early Access v2.1: which MSB software (14 Nov; Sol: "an optional drop down, just like what we have in the other flow").** On `feat/early-access-msb-software`: picking "MSB software we use" in step 3 opens an optional, searchable list styled like the country picker, "Which software? (optional)". It lists 15 MSB products, each checked on its vendor's own site on 14 Nov (Canadian counter software first; the sources are in the page's comment), plus the Western Union, MoneyGram and Ria agent systems and "Software we built ourselves". A name that is not listed is used as typed, offered below the matches so the row on top is the one Enter picks. Opening a picker by tapping it waits for React to draw it, then brings its list into view inside the stage, measured against what is really on screen (on iPhone the stage runs under Safari's toolbar), and never focuses the picker that is closing. The answer goes to the server as `details.software` (120 characters at most, `server/src/enquiries/v21.ts`), the step's summary reads "MSB software we use (CurrencyXchanger)", and unpicking "MSB software we use" clears it. No market share data exists for this niche, so the order is a judgement.
- **Early Access v2.1 in Safari, and its sound (14 Nov; Sol: "it should run not only in Chrome but Safari and Firefox", "the audio runs ahead").** On `fix/early-access-safari-audio`: Safari drew the back of the ID ticket over its front, mirrored, because it does not always honour `backface-visibility`; the page now hides the face turned away itself, in every engine (checked in WebKit, and by a browser test in CI). Sound: Safari and Firefox start a page's sound only after a click, a tap or a key, and every sound asked for before that waited and then played at once ("running ahead"). The first click, tap or key now starts the sound (with the silent sample iOS needs), and a sound that cannot play yet is skipped, never queued. In Chrome the sound measured at a normal level on staging (the step bell peaks near minus 19 dB). Firefox could not be launched on the build machine, so it is checked by reading, not by running.
- **Early Access v2.1: the sound lands with the picture (14 Nov; Sol, Safari: "the audio wasn't synced and there's a delay").** On `fix/safari-audio-sync`: measured in WebKit and Chromium, every reveal sound fired from a main-thread timer 5 ms ahead, with nothing allowed for the browser's output delay (16 to 35 ms on built-in speakers, 150 ms or more on Bluetooth), and a timer landing in one of WebKit's 110 to 130 ms stalls early in the reveal made its sound later still. Now the reveal's beats (the logo's bloom, lock and settle, the status lines, strain, rip, the reel ticks, each ID character, the reveal chime and the mail sound) are placed on the audio clock about a third of a second ahead (`_cueAt`), for the moment they must be heard, with the latency the browser reports taken off (`_lat`, capped at half a second), and the logo's three beats follow its own CSS animation's start (`_anchorToLogo`). Presses still sound at once. Nothing is placed while the context is paused, a beat it is too late for is skipped, and a pause or a failed send calls off what was placed (`_cancelPending`), so the #700 rule (no burst) holds. "Claim my desk" pressed within 260 ms of the last answer no longer leaves that answer's chime ringing inside the logo moment. The reel ticks and the ID's characters are placed 0.9 s early when their moment is known, so a slow output (Bluetooth, a quarter of a second or more) still gets its first tick, and no reel tick is placed on or after the moment the ID locks. A context paused from outside is asked to run again by the next beat, which is still skipped. Tests: `tests/e2e/early-access-audio.spec.ts` (Chromium in CI; also run locally in WebKit, which CI does not run). Whether Safari reports a Bluetooth device's full delay depends on the device; the built-in speakers report 15.6 ms.
- **Early Access v2.1: a CurrencyDesk ID never reads CD-XXXX (14 Nov; Sol: "this should all be unique ... that should be real").** On `feat/cd-id-real`: the ID's four letters come from the shop name; a name with fewer than four Latin letters (a number such as "34343", or a name in another script) borrows them from the shop's address, then the owner's name, and X pads only when none of them has a letter (`cdIdLetters` in `server/src/enquiries/cd-id.ts`). The ID is still minted once per accepted application, stored on `enquiries.cd_id` and unique across applications and staff. Setup now shows it too (`feat/setup-shows-cd-id`, stacked on this): `GET /api/onboarding/:ref/state` sends the issued ID as `application.cdId` and as the `cdId` answer, a saved copy cannot replace it (`PUT` drops it), and setup's "Your CurrencyDesk ID" shows it, Recognised. It is shown, never a key: setup still opens only from the reference in the email's link, a typed ID is not looked up ("To open your setup, use the button in the email we sent you."), and `/api/onboarding/<ID>` is a 404, because the ID is theirs to quote and its letters come from the shop's name. Applications from before v2.1, with no ID, show their reference as before. After review (`fix/review-setup-id-software`): the hint under the ID says "It stays yours. Quote it whenever you write to us.", not that it signs in, because it does not yet; their own ID, typed key by key or pasted, without its second hyphen or with a typographic dash, is still recognised and never looked up, and nor is part of it while they correct it; a stranger's ID pasted with typographic dashes is an ID too; a six-character code typed with a space after four letters is still looked up as that code. Next: launch makes the ID the owner's sign-in (protected surface), and that PR restores the sign-in sentence.
- **The sign-up secrets tests no longer fail now and then (in review, 15 Nov).** On `test/onboarding-secrets-flaky-walks`, based on `staging`. Five tests in `tests/e2e/onboarding-secrets.spec.ts` type the owner's password on screen 5, and they failed about once in 15 to 20 runs, most often as "button[style*="--cd-cta"] not found" mid-walk. The page was right; the test typed too soon. Each screen puts the cursor in its first field one frame after it appears (`focusStage` in the design). When that frame came after Playwright had focused the password box and before it typed, the password went into "Your name". The password box stayed empty, so Continue stayed disabled, and a disabled Continue has no `--cd-cta`. In "a password typed mid sign-up is never saved" the same race put the password inside the saved `ownerName`, which reads like a #431 leak and is not one. The tests now wait for each screen to place its cursor before typing on it (`arrived`). Every check is the same as before. A person cannot hit this, because the frame runs before the screen is first painted. To prove it, the page's frames were held until Playwright focused a field and released before it typed. Under that hold the old spec failed all five password tests in Chromium and WebKit, and the new spec passes.
- **Staging-only delivery (13 November 2026).** Render confirms separate `currencydesk-staging` and `currencydesk` services in the user-confirmed workspace. Their current sources are `main` and `release`, respectively, and their live deploys are `cab672f` and `b56dd78`. The dedicated `staging` branch has been published at the tested PIN-feedback candidate `90bf990`, without moving `main` or `release`. The four GitHub workflows now also run on pushes to `staging`. `docs/DEVELOPMENT.md` describes the source-branch transition and promotion boundary. Pending: point only the staging service at `staging` through Render's settings; the available connector cannot change an existing service's branch or read its environment variables. Database/provider credential isolation and direct HTTP health remain unverified; separate service names are not proof of data isolation. No hosting configuration, database, main branch or live deployment was changed by this delivery setup.
- **Shop-ready core review and ignored-PIN feedback (13 November 2026, local branch `fix/ignored-pin-save-feedback`).** Reviewed from `origin/main` at `cab672f`. The browser persistence bridge now shows "Set your till PIN in Settings → My account." once per session when a successful settings save returns `pinsIgnored > 0`; saving continues and no PIN is set through the snapshot. `tests/e2e/ignored-pin-save.spec.ts` first reproduced the missing notice, then passed at 1280 and 390 pixels against disposable local Postgres, including another save, unchanged server PIN status and restoration of the shared desk snapshot. The adjacent PIN-permissions and owner-settings seams pass too (7 tests together). The operating-day gate and customer journey pass together (17 tests); these remain separate evidence for the demo shop's full shift and a new shop's onboarding, not a complete new-shop shift. Build, browser parse/public-claims/sanctions checks, server typecheck, and 56 targeted PIN/persistence server tests pass. The default embedded server run has 1,290 passing tests, 2 failing account-switch tests, 2 failing route-sweep setup suites and 641 skipped tests: the switch queries a ledger table absent from PGlite, and the sweep suites require `TEST_DATABASE_URL`. The switch file passes all 10 tests on local Postgres. The full Postgres server suite and live/staging deployment were not verified. The August readiness percentages in `ROAD_TO_DEPLOYMENT.md` are historical, not a current launch assessment.
- **The Vault flags Low stock only below a floor the owner set (in review, CD-133).** On `fix/vault-floors`: `os-src/cdos-vault.jsx` carried York FX's own reorder levels (CAD 120,000, USD 40,000 and so on) as every shop's fallback, so a desk with no floor set saw Low stock on every currency it held, 40,000 CAD included, while the Rates app's Cost & stock (which only reads the owner's floors) said nothing was running low. The table is gone: a currency with no floor shows "No floor set", a floor from Settings (`vaultFloors`, `vaultReserveCad` for the home currency) flags that currency, and the low-stock notification suggests an order to twice the floor as it always did when no target was set. Settings says blank means no floor. CD-133's other parts: board rates are #659; Reports opening the Vault could not be reproduced on 6 Nov.
- **Rates v2.5, a flag for every currency (#658; not reviewed).** On `feat/rates-all-flags`: `shared/currency-face.js` maps every currency the market feeds offer (open.er-api.com and openexchangerates.org, 165 codes) to its country's flag; 130 more images from flag-icons 7.2.3 (MIT, the set the design uses) in `assets/flags`, 158 in all, checked to hold no script. XAF, XCD, XOF and XPF are each shared by several countries, so they show a plain tile instead of two loose letters. The Board, the currency panel, Cost & stock, Pricing & rates, Guardrails, the public rate page and the window screens all draw from it.
- **Rates v2.5 against the engineering standard (on staging, #657; not reviewed).** On `fix/rates-standard`, after reading the standard against the Rates work: the server's margin floor check is Decimal, not floating point (§3: a deal exactly at a 0.5% floor read as 0.49999999999999994%); the cash figures the Rates screens show are the server's, not worked out in the browser ("the browser renders cash, it never computes it"): `GET /api/ledger/position` now gives each currency's `avgCostHome` (hidden with the other cost figures from roles that cannot read earnings) and the whole branch's `unrealizedPnlHome`, and Cost & stock shows the ledger's market value (at the rates the shop last published) instead of multiplying in the browser; reads that may fail now say what failed (§5); the casts and non-null assertions in the new server code say why they are safe (§2.3). Known and left for the team: #654 is far over the 400-line PR rule and several Rates PRs reached main with Sol's OK before the CTO's review (standard §8).
- **Rates v2.5 guardrails, checked by the server when a deal posts (on staging, #656; not reviewed).** On `feat/rates-server-guardrails`. Until now only the new-deal screen held a deal to its margin floor, so a deal posted straight to `POST /api/quotes/:id/post` went through at any margin. `QuoteService.post` now measures the deal's margin as the screen does (booked spread plus fee over the deal's home side) against the floor for its foreign currency (`server/src/rates/guardrails.ts`, the browser's `floorFor` ported and tested against it), from the shop's settings in `tenant_state` `cdos_settings`. Under the floor with `marginEnforce` "block" (the default) the post is refused (422 `MARGIN_BELOW_FLOOR`) unless the request carries `marginOverrideReason` or a manager already overrode the rate with a reason; "warn" posts. Every deal under its floor is audited as `deal.margin_below_floor` with who, why and how far under. The new-deal screen sends the reason it already asks for. The teller who posts still gives the reason (the design says managers override; that is Sol's call).
- **Rates v2.5, Take it further, and who may frame our pages (on staging, #655; not reviewed).** On `feat/rates-take-further`: the Website & window tab's Take it further. Own domain: the owner sends the domain and registrar (`POST`/`DELETE /api/rate-page/domain-request`, `site:publish`, audited, migration 068 `shop_rate_pages.domain_request`); it lands in the team's inbox as an enquiry of kind `contact` (the admin console's messages) and the desk shows it as requested until cancelled. Embed: a code to paste that frames the live `/r/<address>` page (the design's plugin and script do not exist). Fully custom: Contact sales (`/contact`). Security: no page said who may frame it, so any site could frame the desk (clickjacking). Every HTML answer now says `frame-ancestors 'self'` (and `X-Frame-Options: SAMEORIGIN`), except `/r/` pages, which any site may frame; a policy a route sets itself (the logo's sandbox) is kept (`server/src/app.ts`).
- **Rates v2.5, closing the gaps to the design (on staging, #654; not reviewed).** Measured against the v2.5 handoff on 5 November, after Sol saw the plain first Board on staging. Done on `feat/rates-design-gaps`: the drag handle works with a finger or a pen as well as a mouse, and a row dropped on the one below moves one place down; the design's currency panel (a row's › opens it: market, what the desk paid or buys at, what it sells at, the margin against the floor and target, the currency's own spread or the default, cash on hand, on or off the board); You paid and You keep columns when the server gives the desk's cost (`GET /api/ledger/position`; not on a Rates plan, and without the cost for a role that cannot read earnings); Lock rates, kept by the server for the branch (`PUT /api/rates/lock`, migration 067): no publish and no market sync while locked, owners and managers only, audited, and the desk's top-bar lock is now the same lock. Pricing settings and roles, on the server (`server/src/state/owner-settings.ts`): a teller changes none of the pricing keys (they were on the teller allowlist, while Settings told tellers only the owner could), a manager prices (`PRICING_KEYS`: spreads, pinned rates, the fee, rounding, rate-hold time, feed name, default spread), and the guardrails (`marginTargetPct`, `marginFloorPct`, `marginEnforce`) are the owner's; the Pricing console offers the same. Pricing & rates is now the design's tab (`os-src/cdos-rates-pricing.jsx`; the old console stays only behind the standalone Pricing app), with commission tiers (Settings `feeTiers`; `ratesBoard.feeFor` picks the fee for a deal's size, and the new-deal screen follows it until the teller types a fee). The Guardrails tab (`os-src/cdos-rates-guard.jsx`): the levels, what happens below the floor, a floor per currency (Settings `marginFloorByCcy`, owner-only, read by `ratesBoard.floorFor` on the Board, the panel, Pricing & rates and the new-deal margin check), and this week's overrides from the desk's deals. Cost & stock (`os-src/cdos-rates-stock.jsx`): cash at cost, at market, if sold now and running low, by currency, recent cash bought, from `GET /api/ledger/position`, the Board's market and `GET /api/ledger/vault/movements`; a Rates plan shows the owner what Full System adds and hides it from staff. Record cash bought (from the tab or a currency's panel) posts a vault receipt with `costHome` (`vault:move`). The Vault's receive form dropped what a delivery cost (`creditVault` never sent `costHome`); it sends it now. The feed sheet (the header's Live feed button): where the market column comes from, the platform's one hourly feed, with holding today's rates as Lock rates and typing them as pinning in Pricing & rates. Still to build: Website & window's "Take it further" (decisions needed: whether other sites may frame the public rate page, and how a custom-domain request reaches the team), and the server checking floors and overrides on every deal (today the new-deal screen checks them in the browser). Known, not ours: `quote-truth` fails when `cheque-fee-notice` and `phone-new-transaction` run before it on one database (a till left open by another person); it fails the same way without this branch and passes alone.
- **Rates v2.5, the Board in the design's own look.** `os-src/cdos-rates.jsx` now follows the v2.5 design file line for line: the design's style strings are kept as written and turned into React styles by `css()`, under the design's tokens (Archivo, Space Mono, `--primary #1D6B45`, and the rest) on the window's root. Header "Today's rates" with the feed pill (provider, hourly, how long ago); folder tabs Board, Website & window, Pricing & rates as a real tab list; the board as the design's table (drag handle, flag, code and name, Market, We buy, We sell, Over market, On board), cards under 880px, a rail at 1240px and over with the publish state ("Unpublished changes" or "Live on your site and window"), Publish, who published last and recent publishes; the dark "What customers see now" with flags, Open full screen (the first window screen) and Copy link; the "What is this?" tips and the toast "Published · your site and window updated". Rows reorder by drag or Alt+Up/Down. Every currency shows its flag and English name from one shared file, `shared/currency-face.js` (28 flag images in `assets/flags`, from flag-icons, MIT; any other currency gets its emoji flag). The design's You paid / You keep columns, Cost & stock, Guardrails, Lock rates, auto-publish and the currency drawer are not built yet; until cost is known the board shows Over market.
- **Rates v2.5, the Website & window tab.** The Rates app has a third folder tab between Board and Pricing & rates (`os-src/cdos-rates-site.jsx`). Rate page: the owner types the page address (`/r/<address>`), saves it, and turns the page live with a switch; the line under it says "Private. Nobody can open this address until you turn it on." or "Live. Anyone with the link sees your published rates.", with Open page and Copy link. A manager or anyone else sees the address read-only and "Only the owner can take the rate page live." Window screens: every screen with its kind, layout and theme, Open screen (`/s/<token>`), Copy link, and, for staff with `rates:change`, Retire (after a confirm) and an Add screen form (name, TV or tablet, one or two columns, dark or light, show hours). The server's refusals are said in words (address taken, bad address, no address yet, not allowed). A teller sees both cards and changes nothing.

- **Rates v2.5, fixes from a review of the whole Rates stack (5 Nov 2026).** The Board loads the market again once the shop's home currency is known (it kept the first render's, so a board opened before the desk's pack arrived could be priced in CAD). Pinning or unpinning a rate counts as a change, so Publish sends the pin the market sync reads. A Settings publish clears the public answers, so the rate page and screens show new contact details and hours at once rather than after 5 minutes. Lines sent without a week replace the week, so hours and week never disagree; a shop with only text hours keeps them when it publishes from Settings until a day is set there (it used to be overwritten with the template week). A shop closing at midnight says 12 am, not 12 pm. The editor sends what was typed in the last moment when the tab closes, brings the fee note in step once per opening (a refused save no longer loops), and the Auto-publish switch goes back to the server's answer on a network error. Addresses made from accented names keep the letters whole ("zurich", not "zu-rich").
- **Rates v2.5, the rate page joined to the rest of the desk.** The owner's first-run tour has a step after the shop, "Your rate page", on the Rates window's Website & window tab (`data-tour="rate-page"`; dropped when the dock has no Rates). The page shows the shop's service fee: the rate page editor keeps `feeNote` in step with Pricing's Default commission (`settings.defaultFee`, "A service fee of 5.00 CAD may apply to each exchange.", empty when there is none) each time it opens, and "Always on your page" says what it is; the public answer carries it and the page adds it under the rates. Texts → Broadcasts has "Add your rate page link" once the page is live.
- **Rates v2.5, a window screen says it is on.** Migration 066 adds `window_screens.last_seen_at`. Each time a screen asks for its rates (`GET /api/public/screens/:token`, every minute) the server notes it, at most once a minute per screen whether the answer came from memory or the database (`screenSighted` in `server/src/rates/public-board.ts`), never for the desk's own preview (`?preview`, which embedded screens send) and never for a link that is not a screen; the screen's id is not in the public answer. `/api/window-screens` returns `lastSeenAt`. The screens page shows each screen as the design does: "On · seen just now" (green, asked in the last ten minutes), "Last seen 2h ago" (amber) or "Not opened yet", and asks again every 30 seconds while open; the overview tile's dot is green when any screen is on.
- **Rates v2.5, Auto-publish: a board that follows the market, in the shop's own currency.** Migration 065 adds `branches.auto_publish_rates` (off). The publish rail has the design's Auto-publish card; staff with `rates:change` switch it (`PUT /api/rates/auto-publish`, audited as `rates.auto_publish` with old and new), a teller sees it disabled, and `GET /api/rates` tells signed-in staff whether it is on. The hourly market sync (`syncMarketRates`) now also publishes every branch with it on, each from the same pull, and names any branch that failed. Every market publish, York FX's included, now puts the feed's CAD-per-unit mids into the board's own home currency first (`midsInHome`, the same arithmetic as the desk's `homeMarket`) and skips a board whose home the feed does not price; before, it wrote Canadian dollars into any board. Rates a shop pinned in Pricing are now marked on the board (`pinned: true` in the publish body) and the market sync never moves them; before, the hourly sync overwrote York FX's pins. A new shop opens with Auto-publish on (Sol, 5 Nov 2026: `provisionDesk` sets it on the shop's first branch); shops that already exist keep what they have, and the owner can switch it off. Not changed: a board can be quoted for 70 minutes while the sync is on (`boardMaxAgeSeconds`), so a shop with Auto-publish off still has to publish within the hour for quotes to work.
- **Rates v2.5, one set of opening hours and contact details for Settings, the rate page and the storefront.** Hours by day (the rate page's `week`) are the source. Saving a week, from Rates → Website & window or from Settings → Business profile (`PATCH /api/tenant` now accepts `week`), also writes the lines the storefront's Visit page shows (`hoursFromWeek` in `server/src/rates/rate-page.ts`: "Mon to Fri" / "9:30 am to 6 pm" / "Closed"), so the two public sites agree. Settings' Business hours are now the same seven-day editor (the free-text rows are gone; the template week is the old template rows) and its preview lists the lines the server will make. `GET /api/tenant` now returns `siteConfig`; it never did, so Settings' code that takes what the shop already published had nothing to read. The contact and hours fields in the desk's Settings are the owner's (`server/src/state/owner-settings.ts`), so: an owner's save on the rate page is copied into Settings; a manager's is offered to the owner in Settings ("Your rate page has newer contact details or hours", Use the published details), which reads the published profile each time Business profile opens and asks before publishing over a newer one (`siteConfigAt` is when this desk last took or published it). The rate page editor's Use your desk logo takes the logo set in Settings (drawn through the same 240px canvas into a PNG, so an SVG logo becomes plain pixels before the server's PNG check).
- **Rates v2.5, the shop's logo and the design's screen options.** Migration 064. The logo: the desk draws any PNG, JPG or WebP onto a 240px square and sends the PNG (`PUT /api/rate-page/logo`, rates:change; `DELETE` removes it; `rate_page.logo` in the audit). The server (`server/src/rates/logo.ts`) takes only a base64 PNG with the PNG signature and an IHDR of at most 1024 by 1024, up to 256 KB, never SVG, and serves it back only as `image/png` with `nosniff` and `default-src 'none'; sandbox`: for a live page (`/api/public/rate-pages/:slug/logo`), the staff preview (`/api/rate-page/logo`) and screens that show it (`/api/public/screens/:token/logo`), each with `?v=` of the upload time. The rate page and screens show it in place of the initials. Screens: every kind the design has (TV, on its side, tablet, strip ticker), rotating pages (eight seconds, with dots), and what shows on screen (flags, names, clock, logo; shown unless switched off, `window_screens.show`), and the screen answer carries the shop's week and regulator for open or closed and the footer. The tab's screen setup has all four kinds, three layouts and five Show on screen switches. Removing a shop removes its rate page (the key cascades, 063).
- **Rates v2.5, the Website & window tab in the design's own look.** `os-src/cdos-rates-site.jsx` follows the design's "isSite" with its style strings as written, using the Board's helpers (`window.CDOS.ratesUi`: `css`, `Flag`, `Switch`, `seg`, `pill`, `useWidth`). Overview: two tiles, Window screens and Rate page, each with a live preview (the first screen at `/s/<token>`, the page at `/r/<address>?preview`, so a private page previews too), the address, Copy link, Open and Set up or Edit; the rate page tile says Private until it is live. The rate page editor ("Your online rate page"): Your brand (initials; logo upload is not built), Shop name and the short line; Where to find you and Opening hours by day (switch, opens and closes in half hours), marked "Synced with Settings · Business profile"; What your page shows (converter, hours and map, compliance page) and Currencies (Top 6 or Choose, chips with flags and their order); Always on your page (regulator, registration number, compliance officer; the owner's only). Changes save as you type and the phone or computer preview reloads after each save. Under the preview, not in the design file: the owner's Rate page live switch ("Private. Only your staff can see it until the owner turns it on.") and the page address. Window screens: the shop's screens as cards and Add a screen; the selected screen's name (saved after a pause, and before any other screen change), link, Copy link, Open, and the ⋯ menu with Reset link and Remove screen; Screen (TV in landscape or Tablet on the counter), Layout, Look, Show on screen (opening hours), a scaled preview in a bezel, and the currencies on the screen; then Set up a screen, Once it's running and the security note. A manager edits the page and runs the screens; a teller sees everything disabled. Not built from the design: Take it further (own domain, plugin, paid sites).
- **Rates v2.5, a rate page for every shop, and the editor's server side.** Every shop has a rate page from the day it opens (`ensureRatePage` in `server/src/rates/rate-page.ts`, called when a shop is provisioned and on the first `GET /api/rate-page` for a shop opened before this): its address is the shop's site slug, or one made from its name, and the next free one (`-2`, `-3`) when another shop holds it; private until the owner turns it on. Migration 063 adds `shop_rate_pages.content`: what the shop wrote (display name, a short line, which parts show: converter, hours and map, compliance page; which currencies: the board's first six unless picked; the regulator block). `PATCH /api/rate-page/content` (rates:change; the regulator block is site:publish, the owner's) validates every field, writes contact and hours by day into the business profile (`tenants.site_config`, with `week`, seven days Sunday first of `[opens, closes]` in half hours or null) so Settings and the page say the same, and audits `rate_page.content` with the fields and, for the regulator, old and new. Settings saving its own profile fields keeps the week. The regulator block starts as the shop's legal entity's regulator and registration number. The public answer and `GET /api/rate-page/preview` (staff, signed in, live or not, never cached) are the same answer: name, line, week, switches, the regulator only with a name and a number, and the first six currencies or the picked ones. `POST /api/window-screens/:id/reset` gives a screen a new link and the old one answers 404 at once (`window_screen.reset`). The rate page's `?preview` reads the preview answer; a window screen shown inside the desk skips its start screen and offline note.
- **Rates v2.5, the public pages in the design's own look.** `rates-public/rate-page.html` follows "CurrencyDesk Rate Page.dc.html" with its style strings as written and its own fonts served from `/web/fonts` (Instrument Serif, Schibsted Grotesk, IBM Plex Mono; no call to Google): a sticky bar with the shop's initials, name and Call; the hero; the dark "Today's rates" card with a flag, code and English name per currency and "Published HH:MM" in the shop's clock; Display, which shows the board full screen with a clock and leaves on Escape; the converter as the design has it (opens on "I want to buy": you pay us at our selling rate; "I have foreign cash": you get at our buying rate; the amount is in the foreign currency); Find us and Open; the footer. Rate cells may grow past the design's 92px so a six-place rate never runs into the next. `rates-public/window-screen.html` follows "CurrencyDesk Window Screen.dc.html": sizes worked out from the screen, flags and names, a clock in the shop's time zone, the start, offline and link reset states, Archivo and Space Mono as on the desk. Currencies fill the columns evenly (the design's sizing put a short list all in the first column). Both load `shared/currency-face.js`. The public answers now carry `shop.timeZone`, the publishing branch's zone (else the shop's first branch), and none when the zone is not one the runtime knows. The pages already handle what the rate page editor will add (`shop.week`, seven days Sunday first of `[opens, closes]` or null; `shop.regulator` with name, number, officer, body, registry link, rules and ID list; `shop.tagline`; `shop.show` switches): with a week and a time zone they say Open now or Closed and when the shop opens next, and with a regulator they show "Registered with ..." and a Compliance page at `#compliance`. Neither file names a shop, a currency or a regulator; a test refuses `CAD`, `FINTRAC`, `AUSTRAC`, `FCA`, `BSP` and em or en dashes in both.
- **Rates v2.5, the public pages: a shop's rate page at `/r/<address>` and a window screen at `/s/<token>`.** Two hand-written files, `rates-public/rate-page.html` and `rates-public/window-screen.html`, the same for every shop and holding no shop data; each reads its own address or token from the path and asks `/api/public/`. They are on the static allow-list by exact name. Shop text is written with `textContent`, never as HTML (a test refuses `innerHTML` and friends in both files). The rate page shows the shop name, today's published rates (per 1 unit in the home currency), a converter (selling foreign cash at we buy, buying at we sell), where to find the shop and its hours, and "Website by CurrencyDesk"; a page that is not live says "This rate page is not available." It refreshes every 5 minutes. The window screen is full screen in the screen's theme and layout (two columns splits the list), shows a clock and the hours when the screen shows them, refreshes every minute, and clears to "This screen link is not active." when the screen is retired (within the 30-second browser cache). The public answers now carry the shop's public contact (`phone`, `email`, `address`, `city`, `region`, `postal`) and `hours` from `tenants.site_config`, which the storefront already publishes; a screen gets `hours` only when it shows them. Open or Closed from hours is not shown: site_config hours are free text. `{shop}.currencydesk.app` needs wildcard DNS and is not in this change.

- **Rates v2.5, server part one: one publish per shop, shown wherever the shop's customers look.** Every public surface reads the shop's latest published board from `rate_boards` (`server/src/rates/public-board.ts`), priced with `storefrontDisplayPair`, and only `code`, `buy` and `sell` leave the server. `GET /api/public/rate-pages/:slug` is the shop's rate page: 404 until the owner names it and turns it on (`PUT /api/rate-page`, `site:publish`, administrator only), and 404 while the shop is suspended. `GET /api/public/screens/:token` is one window screen, reached by a 32-character random token minted by the server; an empty currency list shows the top six of the board in board order. Staff with `rates:change` create, change and retire screens (`/api/window-screens`), always in their own shop; anyone at the desk can list them. Every change is in `audit_events` (`rate_page.change` with old and new, `window_screen.create`, `.change`, `.retire`). Public answers carry `cache-control: public, max-age=60` (screens 30); the `/api` no-store hook now leaves a public header set by a route under `/api/public/` alone and still marks everything else no-store. Migration 062 (`shop_rate_pages`, `window_screens`). Nothing is tied to York FX or CAD: the home currency is the board's legal entity's. The desk Rates app, the public pages themselves and retiring the old Rate Board and Pricing apps are the next PRs.
- **Rates v2.5, the desk side part one: the Rates app replaces the framed York FX Rate Board.** The dock's Rates window now opens `os-src/cdos-rates.jsx`, not `YorkFX/YorkFX Rate Board.html` in an iframe (the page stays until the old apps are retired). Two folder tabs: Board, and Pricing & rates (the existing Pricing console, unchanged). Board loads this desk's own server board (`GET /api/rates`), the market (`GET /api/rates/market`, raw CAD-per-unit mids divided into the shop's home currency without rounding; the ticker's six places moved small-unit currencies such as VND by 0.56%) and recent publishes (`GET /api/rates/history`), and shows each currency's market, we buy (mid x (1 - m)), we sell (mid / (1 - m)), the spread against the shop's target and floor, an on-board switch and up and down order. A pinned rate (Pricing's `spotOverride`) beats the market, which beats the last publish. "Unpublished changes" means something somebody changed here (on or off, order, a spread or a pin); a market that moved since the last publish is its own line, and Publish sends it. Publish posts to `POST /api/rates/publish` and refuses a shown currency with no rate, by name. "What customers see now" is always the last publish, never the draft. Staff without `rates:change` (tellers, supervisors) see the board, a read-only line, and no working Publish; the server refuses them anyway (403). The preview's six-place figures use exact integer rounding, half-up like the server (`os-src/rates-board.js`). Under 640px the Market and Over market columns hide. Cost & stock, Website & window and Guardrails are later slices.

- **The rates sync does not read the database every 15 minutes.** The timer in `listenServer` reads the newest `market_rates` row. When that row is older than the gap, it fetches the provider, inserts one snapshot, and publishes one board for the demo branch, keeping that board's margins, spreads, show flags, and order. The gap is exactly 60 minutes. Every `RATES_SYNC_MINUTES` value is clamped to 60, lower and higher. A value other than 60 logs one boot warning and is ignored. After a fresh snapshot the timer waits the full 60 minutes. A snapshot that is already part way through that hour waits only the remainder, so a restart does not add a second full hour. A failed pull tries again after 10 minutes. A board the market sync published is refused after 70 minutes (4200 seconds). That cap is fixed. `RATES_SYNC_MINUTES` of 15, 120, or 1440 still schedules the next pull at 60 minutes, and a board 69 minutes 55 seconds old is still quotable. A board stays quotable for 12 hours (43200 seconds) only when the sync is off and `published_by` is a staff id on that same tenant (`staff_users`). That cap is `min(12 hours, a positive finite RATE_BOARD_MAX_AGE_SECONDS, or 12 hours when that value is missing)`. Provisioning (`system:provisioning`), seed, market sync, an unknown publisher, and a lookup that fails stay at 70 minutes. `RATE_BOARD_MAX_AGE_SECONDS` can only shorten either cap. An invalid, negative, NaN, Infinity, or zero value leaves the cap as it is. `3600` refuses a staff board at 3 hours. `1e12`, `NaN`, and `-5` keep 12 hours. The health check still marks a pull older than 180 minutes as down. The ticker still drops the day change when the snapshot is older than 24 hours. `RATES_SYNC=off` still disables the timer. Rate maths, margins, and staff publish are unchanged.

- **Shop domains do not poll the database every minute.** The host map loads once when the server builds the app (`refreshSiteDomains` in `server/src/app.ts`). Saving or clearing a domain on `PATCH /api/tenant` writes the audit row, then reloads the map. Deleting a desk that had a domain does the same. If that reload throws, the server logs a warning and the reply stays 200. The safety timer loads the map later. Instant reload is this process only. Staging and live each run as one instance. Live uses the paid 1c-2g plan named above. Staging is a separate service and is not in render.yaml. With more instances, the safety reload can lag up to 30 minutes. The gap is 30 minutes, or longer when `SITE_DOMAIN_REFRESH_MINUTES` is set, and never longer than 24 hours (1440 minutes). A value under 30 is treated as 30. A request whose Host is not a saved shop domain does not query `tenants`. A Host with one trailing dot matches the saved domain. Neon can suspend after 5 minutes with no queries. `/api/health` and the rates sync are unchanged.

- **A temporary password cannot use the API.** While `staff_users.must_change_password` is set, a live session is refused with 403 `password_change_required` on every protected `/api` route, including `GET /api/staff`. The check is one hook, `registerPasswordChangeGate` in `server/src/auth/password-change-gate.ts`, before the handler. `POST /api/auth/change-password` and `POST /api/auth/logout` stay open. So do the sign-in doors (`/api/auth/login`, `login/start`, `login/verify`, `forgot`, `reset`) and routes that never read the session (health, public rates and pages, the storefront, webhooks, onboarding, signup). A path with `..` or an encoded slash is not treated as public. A wrong current password leaves the flag set. A successful change clears it, keeps this session, revokes the others, and the same cookie can call the API again. A session without the flag is unchanged. Issue #419.

- **Sign-up keeps no secret in the browser.** The onboarding page saves its answers under `cdos_onb_v2` so a reload resumes the flow. That copy never holds the owner password, the verify code, any field whose name starts with `card`, or `backup`. A copy saved before this fix is rewritten without them when the page loads; one that will not parse is removed. After launch the key is removed, and the page's save call removes it again on every later render instead of writing it back. A reload once the server says the desk is open (`createdDesk`, or `paid` or `launched` in the answers) does not write the key and does not PUT. That reload still opens on Let's open your desk, the same screen main opens. After a reload the password, code and card fields are empty and are typed again; every other answer is kept. The server's `stripSecrets` (`server/src/routes/onboarding-public.ts`) drops the same fields, now including `code` and `cardName`, so `GET /api/onboarding/:ref/state` never hands them back. The page's own save PUTs `__cdOnb.safe` of the answers, so that body has no password, verify code, `backup`, or `card*` field. The browser copy uses that same filter when the bridge is missing. Launch still sends the password. The staging fresh shop opens the same page, so it is covered. Card entry through Stripe Elements is a separate change. Issue #431.

- **Staging routes share one door.** `stagingDoorOpen` in `server/src/auth/staging-runtime.ts` is that door. With no request it is `STAGING` exactly `1`, which is when `GET /api/staging/signin`, `POST /api/staging/enter`, `POST /api/staging/fresh-shop`, and `POST /api/staging/fresh-onboarding` are registered. With a request it is that flag plus `isStagingRuntime` on the Host header. `x-forwarded-host` is not read, so a live host stays closed when that header names the staging host. The six role buttons still require the demo shop `tnt-yorkfx`. Migration 056 adds `tenants.is_test_shop` (not null, default false). Postgres adds it only in that file. The shared boot DDL does not, so a leftover column is not adopted before the migration runs. 056 raises unless the column is absent or is already boolean not null default false. A text column, a nullable boolean, or a boolean whose default is true stops the migration, leaves the shop row as it was, and does not record 056. PGlite runs that same file because it does not run SQL migrations. A database already at 055 with no such column gains it as false. A verified fresh shop sets it true. Issue #412.

- **Staging can open a fresh shop.** `POST /api/staging/fresh-shop` is registered with the same door as the role buttons (`STAGING` exactly `1`). Each request calls `stagingDoorOpen` on the Host header. A live host, a missing host, a spoofed `x-forwarded-host`, or a spoofed `Forwarded` header is 404. The body is ignored, so the call cannot name `tnt-yorkfx`. It holds a pending signup the same way `POST /api/signup` does: slug `stg-<8 hex>`, owner `owner+<id>@staging.invalid`, plan trial, no regulator. The 6-digit code and a one-time password are in that response and nowhere else. Only the hashes are stored. The code is not emailed and is not written to the log. Live signup still emails its code and still returns `{ ok, email }` with no code. It refuses `@staging.invalid`. `POST /api/signup/resend` does not mint a new code for that domain. `POST /api/signup/verify` is the real code step. The right code calls `provisionDesk`. It sets `is_test_shop` true only when that verify request passes `stagingDoorOpen` and the pending row is `stg-` plus `@staging.invalid`. A body field such as `isTestShop` does not set the column. The fresh owner is stored with `mustChangePassword` true. The audit `staging.fresh_shop_created` names the new tenant id. `POST /api/auth/login` stays `403 code_required` for that email. `POST /api/auth/login/start`, on a staging host and only for an `@staging.invalid` owner of a test shop, returns the real 6-digit sign-in code in the body and does not email it. `POST /api/auth/login/verify` is still required. A live host emails that code and leaves it out of the response. Eight creations from one address in an hour succeed; the next is 429 and stores nothing. That count is in memory for the process. No new env var and no `render.yaml` change. The sign-in page shows Start a fresh shop under the six role buttons only when that door answers enabled. Live renders no such button. The button calls `POST /api/staging/fresh-onboarding`, which holds an invited application (`owner+<id>@staging.invalid`, slug `stg-<8 hex>`, no charter number) and does not email. The browser opens the existing desk setup at `/onboarding/CD-...`, the same page an invite link opens, on Let's open your desk. Finishing it calls `POST /api/onboarding/:ref/launch`. The shop is `is_test_shop` only when that request passes the staging door and the application was minted here. The owner sets their own password on the account screen, so `mustChangePassword` stays false, and the existing owner tour follows on `/app`. The confirm screen shows that 6-digit code in a Staging code chip and hides the resend link. It does not email the code. Live onboarding still emails that code and does not return it. `POST /api/staging/fresh-shop` is unchanged. A test shop is refused by every Stripe call in billing with 403 `TEST_SHOP` and the copy "Test shops can't use billing." Stripe is not called. The founding count and the admin overview leave out `is_test_shop` desks and applications the staging door created. That door row is recognised by `doNotContactReason`, which the public form cannot set. `POST /api/enquiries` drops `stagingFresh`, and the count does not read it. Issue #412.

- **A reversal locks that customer.** Migration 054 defines
  `ledger_lock_watch_customer(tenant, entity, branch, customer)`.
  The function takes a transaction advisory lock on a hash of those
  four values. An insert into `ledger_reversals` calls it for the
  reversed deal's tenant, entity, branch, and customer. A new deal
  does not take the lock. Two reversals for one customer run one
  after the other. The lock ends when that transaction commits or
  rolls back. An acknowledgement shares that legal entity row, then
  calls this function, then reads the watch and inserts.

- **Staging has a one-click sign-in.** `STAGING` must be exactly `1`, and `RENDER_EXTERNAL_HOSTNAME` must be `staging.currencydeskos.com`, `currencydesk-staging.onrender.com`, or `currencydesk-staging-pr-<digits>.onrender.com` with `IS_PULL_REQUEST=true`. `GET /api/staging/signin` and `POST /api/staging/enter` call `stagingDoorOpen` with the request headers, which passes the Host into `isStagingRuntime`, and a missing Host counts as empty. A live host, a missing flag, or a shop other than `tnt-yorkfx` is 404. The enter body is JSON and only a role. The 21st call from one address is refused. The flag is not in `render.yaml`. The session lasts three days. A normal sign-in stays twelve hours and clears the staging marker. The login page shows six Enter as buttons only when the config answers `{enabled:true}`. Staging test shops store 0000 as everyone's PIN (`server/src/staging/pin-reset.ts`, at boot after the demo seed and by `npm run staging -- reset-pins`), only when all three gates pass: exactly one `staging` row in the insert-only `db_environment` table (migration 060, written only by `npm run staging -- mark-db` on a staging runtime; no row means live), `isStagingRuntime`, and `tenants.is_test_shop`. The seed's own shop (York FX, `seeded_by = 'staging_seed'`) becomes a test shop when its FINTRAC number is exactly the placeholder `M12345678` and nothing real is on it. A shop with a Persona key, a Persona inquiry, a live Stripe event, a filed report or a real FINTRAC number is never reset, and neither is a person who is also in a real shop. Switching accepts 0000 only on such a shop; no report can be filed under the placeholder. One database role today; role separation is deferred. The banner reads "Staging. Demo data only. Never enter a real customer." It is on the sign-in page while the staging door is open, and it stays up for that session. It takes its own space above the header (`--cdos-banner` moves `#os` and the sign-in screen down by its height, two lines at 360px), never covers it, and keeps the whole sentence. Its X hides it for ten minutes in this browser (`os-src/staging-banner.js`, key `cdos.stagingBanner.hiddenAt`); it comes back on the next page load or app switch after that, never while a screen sits still. Production never shows it. The demo seed inserts `c.adebayo` (compliance officer) and `l.berg` (auditor) only when `STAGING` is exactly `1`, including on a database that already has the other demo staff. An existing row is not overwritten. If `SEED_PASSWORD` is unset, those two get a random password.

- **Staging owner is Jakob Subotic.** A staff row has one role. There is no acting-as. On a staging runtime (`STAGING` exactly `1` and `RENDER_EXTERNAL_HOSTNAME` a staging host), boot creates `j.subotic` (Jakob Subotic, role `administrator`, the Owner) on York FX when that row is missing, and sets `j.masri` inactive without deleting the row or changing its id, role, or password. Sessions for `j.masri` stop. One `staff.deactivated` audit row records it. A second boot does not write again. The Owner one-click button signs in as `j.subotic`. The other five buttons are unchanged. A live host, or `STAGING` unset, leaves both rows alone. Local and CI seeds still create `j.masri` as an active owner. The password is `SEED_PASSWORD` on first create only. When that is unset, it is random and password sign-in is off. Nothing in this path prints the password.

- **The desk snapshot hides an STR from a teller.** `GET /api/tenant/state` returns a suspicious report to administrator, branch manager, and compliance officer. A suspicious report is a submission keyed `STR-`, a basis of structuring, or a kind from the pack's suspicious codes, including SMR. Report history for that filing is treated the same way. The same read returns `ackStr` and `ackStrInfo` to those three plus supervisor. A teller, an auditor, and any other role receive neither. `PUT /api/tenant/state` from a role outside a set leaves the stored report or acknowledgement in place, does not store a new suspicious report, and still saves the other fields. Issue #342.

- **Filing any report is limited to three roles.** `filing:view` opens
  `GET` and `POST /api/ledger/report-filings`. Administrator, branch
  manager, and compliance officer may file any report and may read an STR.
  A supervisor may read an LCTR and may not file any report or read an STR.
  A teller and an auditor get no filing. `GET /api/ledger/transactions`
  keeps the deal and removes the STR tag, the STR link, and the structuring
  fields from a role that cannot see them. The two role sets are
  `shared/str-role.js`. The desk screens are not in this change. Issue #342.

- **The structuring watch is the supervisor and the three STR roles.**
  `GET /api/ledger/transactions` uses one helper, `dealMarks`. That helper
  runs the watch query only when `canSeeStructuringWatch` is true. A teller
  and an auditor get none of the watch fields, and the query does not run.
  A supervisor sees the watch fields and not the STR fields.
  `GET /api/ledger/structuring-watch` and
  `POST /api/ledger/structuring-watch/acknowledge` are those four roles.
  A teller is refused before a row is written. Each acknowledgement inserts
  a new row in `ledger_structuring_watch_acks`, stores the session role,
  and stores the deal ids it saw. The customer stays acknowledged only
  while the current watch deals are that set and the ack time is at or
  after the newest of them. Update, delete,
  and truncate are refused by `ledger_append_only`. A customer who is not
  on the watch is refused and nothing is written.
  `canSeeStructuringWatch`, `STR_KEYS`, and `WATCH_KEYS` live in
  `shared/str-role.js`. The desk screens are not gated here. Issue #342.

- **Filings due share one count.** The Compliance header, the Needs filing list, the bell, the RPT tag, and the badges read `openReportables`. A prepared filing counts, including one whose deals are not loaded in this browser. A filed filing counts as zero due, including one that carries a booking-error flag. When the count is above zero, the header number is amber text on the tile. The menu-bar bell badge and the Ledger nav badge use that same amber, with on-ink text. The Ledger Reportable deals figure is amber when any deal is open. The Dashboard tile Reportable deals reads that same list, and its due number is amber on the panel. The Ledger chip reads that same list. The Ledger chip and the Ledger figure say Reportable deals, and that figure is amber on the panel. Issue #335.

- **A reversed deal stays in the LCTR total.** Cash that was received still counts after a later reversal, whenever that reversal posts. The reversal itself is cash paid out and does not count. The one exception is the reason `booking error, cash not received`. Only a role with `transaction:reverse` can set it: supervisor, branch manager, or administrator. A teller is refused and nothing is reversed. That deal is left out of the cluster. The cluster says "left out: booking error, cash not received. Set by {name}, {16 Jun 2026, 4:00 pm}." in 12px mute type. The name is the staff display name. The clock is the branch clock, 12-hour. A reversed deal that still counts shows a reversed tag on its row. A booking error on a deal already in a prepared or filed LCTR drops that deal from the live total. The filing row stays as it was. A prepared filing shows "A deal in this report was later marked booking error. Check the report before you file it." A filed filing shows "A deal in this report was later marked booking error. Check if the filed report needs a correction." Each booking-error deal is its own flag row, naming who set it and the branch clock. The sentence follows the filing's current status. Deleting a draft filing removes its flags. A filed report cannot be deleted: `ledger_filing_sealed` raises `filed report is sealed`. Issue #327. No reason, or any other reason, still counts. A sealed filing is not deleted. The left-out line still shows when dropping that deal leaves no cluster. The same rule is `shared/lctr-reversal.js`, used by the identity gate and by the desk cluster. Issue #319.

- **A large cash total is the rolling 24 hours before the deal.** The desk clusters and the s.84 identity gate share `shared/rolling-24h.js`. The lookback is elapsed time. It does not reset at midnight. A stored `aggWindowStart` is not applied and is not rewritten. The desk reads the civil date and the time on the branch clock (`branches.timezone`, America/Toronto when the branch has none). The gate reads the deal instant. Two cash receipts that fall inside those 24 hours are one total, including a pair that straddles midnight. A receipt exactly 24 hours earlier counts. One millisecond earlier does not. Exactly CAD 10,000.00 counts. CAD 9,999.99 does not. The settings row reads "Rolling 24 hours" for every role. A stored aggregation hour count does not change an LCTR. The 12h, 24h, 48h, and 72h control is not on a Canada desk. The structuring watch is a separate count of days. Issue #280.

- **The public pages use that same rolling 24 hours.** The home Canada card, the compliance page, and the FAQ say cash received is added over the rolling 24 hours before each deal, and the total does not reset at midnight. The claims check rejects a midnight reset, a 12:00 am reset, a singular calendar day, and each day next to a reset or an aggregation, on every `web/*.html` page and on the in-app help in `os-src` and `web/app/os.js`. A filing deadline of 15 calendar days stays. The small label under a public rule is 12px in the mute ink, which clears 4.5 to 1 on the white card. The marketing pages have no dark theme. "SMR within 24 hours" stays. That is a suspicion deadline, not the cash total. Issue #290.

- **A cheque reversal puts the cash back only in the till that paid it out.** `POST /api/ledger/cheques/:chequeId/reversal` from any other till is 422 `CHEQUE_REVERSAL_WRONG_TILL`, "Reverse this cheque at the till that paid it out. Nothing was reversed." The cheque stays held. No reversal row, no reversal journal, no till movement, and no idempotency row is committed. The same open till still reverses: the net returns to that drawer and the fee is reversed with it. A reversal or a return on a closed or signed-off day is 422 `CHEQUE_DAY_CLOSED` and writes nothing. The cheque detail shows that sentence in the held-cheque state alert and disables Return NSF, Flag fraud and Reverse cashing. The next step comes from `shared/cheque-day-closed.js` on the 422. A return says "Open a new session on the till that paid this cheque out. Then post the return there." A reversal says "Open a new session on the till that paid this cheque out. A supervisor or manager then posts the reversal there." Both also say "The closed day stays as it was." That line is `stays` on the same 422, from the same file.

- **A reversal counts on the day it posts.** `GET /api/ledger/summary` keeps the original deal on the day it was posted, including after that day is closed and signed off. The reversal row is dated when it posts and links to that deal. The later day shows it as its own negative line: volume, fees, realized margin, and the cash, which comes back into the till. A reversal in the same window still leaves that window's money absent, and the void count stays. A cheque return is not a reversal. It does not rewrite the cashing day, and the face is not cash in. The browser renders this summary. It does not keep a second copy of the date rule.

- **The server prices every cashed cheque.** The fee is the saved `cdos_cheque_schedule_v1` row for that type: the greater of the percent of the face and the minimum, half up to the cent. No saved schedule, a null, a blank, or an empty list uses `DEFAULT_CHEQUE_SCHEDULE`, the same list migration 045 writes. A type that schedule does not name is 422 `CHEQUE_TYPE_UNPRICED`: "Nothing was cashed. This cheque type has no fee on the schedule. The owner or a manager can add it in Cheques, Fee schedule." Nothing is written. The fee in the request is not the price. A schedule an owner or a manager saved at 0% still books 0.00.

- **The till summary counts cash that moved.** `cashLegs` in `shared/counter-cash.js` is the rule for the Cash drawer movement card and for large-cash aggregation. A leg counts as cash unless its instrument, trimmed and in lower case, is `cheque`, `electronic_funds_transfer`, `bank_credit`, `money_order`, `bill_credit`, `eft`, `wire`, `draft`, `card`, or `virtual_currency`. That one map is cash in and cash out, so a payout by `money_order` or `bill_credit` is not cash out. `cash`, `none`, a blank, a missing instrument, an unknown name, and a misspelling count the full amount. 12,000.00 received by `electronic_funds_transfer` is not cash and is not a large-cash report. Cash paid out does not count toward that report. Cash taken to issue a money order is #287. The virtual-currency report is #288. A Mixed option, a split pay-in, and the 24 hour window are separate tickets. Cash paid to the customer on a cashed cheque is cash out. The face is not cash in when the instrument is `cheque`. A 1,000.00 cheque cashed for 965.00 beside a 100.00 cash exchange shows CAD in 100.00 and CAD out 965.00. Exactly 10,000.00 CAD cash is the large-cash line. 9,999.99 is under it. Pay-in volume still includes the face. The drawer expected at close is the till balance, which already moved only by the cash paid out.

- **The customer card, the posted deal, and the till payout are one figure.** `calculateQuoteTerms` is the price: `(1/mid) x (1 - margin)`, mid unrounded. On the seed board, 1,000.00 CAD pays 722.10 USD at `0.722103704355`. The card shows that frozen quote. The rate on screen is six places (0.722104) from the shared formatter. The ledger keeps 0.722103704355 for the maths. Before the freeze, `POST /api/quotes/preview` runs the same terms and writes nothing. The old `crossRate` four-decimal rounding is gone. A yen payout is whole units. A remittance face in a three-decimal currency stays at two places. A typed override, and a held text rate, are sent to the server. They are not priced in the browser.

- **Identity verification settings are per shop, and off.** `idv_shop_config` (migration 050) stores the shop id, the provider (default `persona`), an API key reference name, a template id, retention in days, and whether checks are enabled. The flag defaults to false. A shop with no row is off. `GET` and `PUT /api/settings/idv` are the owner's. The shop is the legal entity on the session. A shop id in the query or the body is ignored. The API key field stores the name `PERSONA_API_KEY` or `PERSONA_API_KEY_<SHOP>`, where `<SHOP>` is this shop's site handle, or its name, in capitals, digits, and underscores. Any other name is 400. A value that looks like a key is 400, the reply says to send a name, and the value is not stored, logged, or repeated. GET and the save reply return that name. A field left out of PUT stays as stored. Null clears the key name, the template, and the retention. Null does not clear the checks flag. A wrong type or an unknown field is 400 and does not change the row. A rule failure, such as retention or the template, is 422 and does not change the row. `shopId` is allowed and ignored. Provider-specific field rules live under `server/src/idv/providers/`. 049 is the inquiry-to-shop map, already on main. This change does not alter that webhook.

- **A teller can start a sandbox identity check for their own shop.** `POST /api/idv/start-check` uses the signed-in shop, branch, and teller. A shop id in the body is ignored. The route runs only when that shop's `idv_shop_config.checks_enabled` is true (migration 050, stacked on #267). The shop config names the provider. The route calls that provider's `startCheck` and does not name provider env vars. The Persona adapter reads the env var named by this shop's `apiKeyRef`, or `PERSONA_API_KEY` when that name is empty, and uses the template id on the shop row. The name has to be on the allowlist. If it is not, or the value or the template is missing, the route answers that identity checks are not connected and does not reserve a slot. A per-shop advisory lock reserves the slot before that call. The `reference_id` is random. The inquiry row is written before the provider call. A shop at the in-progress cap (5) is refused. The provider call retries 429 and 5xx three times and does not queue. No images and no provider personal data are stored. `inquiry.created` and `inquiry.started` set the inquiry to in progress. `inquiry.marked-for-review` sets needs review, which is not a pass, and the deal is not released. This route does not reserve a credit, and `reportKycUsage` is not called. Migration 051 adds `idv_inquiries.status`. The webhook adapter and migration 049 are on main.

- **A sandbox identity check can be started on a client, and the file shows the status.** `POST /api/idv/start-check` accepts `clientId` for a client on the caller's shop. Another shop's client is 404 and no inquiry is reserved. Migration 074 adds `idv_inquiries.client_id` (nullable, no foreign key: client files live on the ledger database). The Persona create call uses API version `2026-09-29`, sends `inquiry-template-id` for an `itmpl_` template (the staging sandbox template is `itmpl_AVBb88sxEE9tJDxDPrTh54H5WGbXtm`), `template-id` for a `tmpl_` template, and `inquiry-template-version-id` for an `itmplv_` template. The reference id is sent as `reference-id`, and `meta.auto-create-account` is false, so no Persona account is created for the check. The webhook matches the stored inquiry id for that provider. The shop and tenant come from that stored row. A `reference-id` on the event is optional. One that disagrees with the stored row is rejected. No name, email, phone, or document is sent. The response id is stored. The rest of the response is not. `GET /api/idv/clients/:clientId` returns that client's latest status word, or null. When client files live on the ledger connection, that read uses it, so a teller is not told the client is missing just because the app database is separate. The webhook subscribes to inquiry events only. Sanctions run in house, so watchlist events are not registered and a watchlist payload is not stored. A passed check is shown as Check passed. A sandbox key (`persona_sandbox`) shows Check passed (test). A production key (`persona_production`) shows Check passed even on a staging runtime. A key with neither prefix follows the runtime, and staging is the test label. The file does not say Approved. A final status (approved, declined, failed, expired) is not replaced by an earlier event, and a replayed event id does not write again, so a finished check does not take a cap slot. `POST /api/idv/start-check` is `customer:write`. An auditor is refused. The client id is limited to 80 characters. The client match includes the tenant. The client file shows that status and a Start identity check button. While the status is needs review the file asks again after 60 seconds. Persona 30-day redaction policy (images, selfies, facial geometry, including Accounts) must be on before any real customer check. CD-219, addendum 4.4. A second start for the same client reuses that check and the same idempotency key. Staging allows only a sandbox key. A live key is refused on every runtime, and any other persona_ prefix is refused. A live host refuses every key. Live Persona is blocked in code until CD-219. A later change needs Sol's yes. A needs review status is not moved back to in progress by a later created or started event. Ten starts in a minute is the shop limit. The webhook body is limited to 256 KiB, and a bad signature is 401. A start writes an audit row. There is no hosted Persona link for the client yet. It does not show an ID image. `npm run persona -- register-webhook` (from `server/`) lists webhooks, then POSTs `https://api.withpersona.com/api/v1/webhooks` for the staging URL unless `--url` is passed. It runs only when `isStagingRuntime` is true. Run `register-webhook` only in an interactive shell, never as a job or a deploy step. If the output may have been kept, rotate the secret. On staging the signing secret is printed on stdout once, with a line to paste it into `PERSONA_WEBHOOK_SECRET` in Render. It is not logged, written to a file, or sent anywhere. `--production` is refused until go-live (CD-219). Live Persona is blocked in code. A second run for the same URL does not create another webhook and does not print a secret. A key without webhook permission gets one plain error. Checks stay off until the shop's `idv_shop_config` says otherwise.

- **Identity-check credits are an append-only ledger.** `idv_credit_ledger` (migration 052) stores a grant, a reserve, a settle, or a release. The balance is the sum of the amounts. A grant is a whole number above 0 and has no inquiry. The service refuses one above 1000, and the table check rejects zero, a negative amount, or a fraction. A reserve holds 1 credit and is refused when the balance is 0. A settle records a completed pass or decline, leaves that 1 credit spent, and is refused unless that shop reserved the inquiry. A release returns the reserved credit for an abandoned, failed, or expired check. Settle and release cannot both exist for one inquiry. A second reserve, settle, or release for the same inquiry returns the same result and writes no row. Update, delete, and truncate all raise. `POST /api/idv/credits` is a platform administrator, and only when `IDV_CREDIT_SANDBOX` is `1`. A shop administrator receives 403. A grant above 1000 receives 400. No purchase and no payment. `GET /api/idv/credits` is the shop owner, for that shop's own balance and entries. Both routes use the caller's shop. This is not connected to a start-check route, a webhook, or the Stripe meter. 049, 050, and 051 are on main, so this file is 052.

- **Posting a quote returns the quote connection before the deal checks one out.** The quote check commits first. The deal is still its own serializable transaction: frozen terms, the idempotency row, and the journal commit together, and a replay of that post returns the same deal. The quote connection is back in the pool before that transaction starts, so a full pool of posts no longer waits forever for a second connection. A single post after that burst gets a connection.

- **The desk has one clock.** Times and the branch civil day are read in `os-src/cdos-desk-time.js`. `deskTime` prints 3:43 pm on a 12-hour desk and 15:43 on a 24-hour desk. `deskDay` is the civil date in the branch zone, so a Toronto evening is still the previous day when UTC has turned, and a Jerusalem minute after UTC midnight is already the next day. The menubar, the ledger date column, the records list, the deal detail, the live activity line, and the Generated stamp call that module. A stored row keeps a 24-hour HH:MM so sorts stay put, and the screen turns it back through the same clock. Issue #161 item 2 (the desktop clock) and issue #240 item 3 (ledger times such as 4:25 am) are this clock. Light faint and mute are #666666, so the ledger time clears 4.5:1 on white, on the page background, on the desk, on the warning card, and on the hover overlays. Dark faint is #aea89f, so the night ledger time clears 4.5:1 on the night panel. The till session lines and the end of day count cells stay with the open till work. The deal screen's own clocks stay with the open quote and currency work.

- **A till's business date is the branch's civil day.** Opening a till and handing it over stamp `branches.timezone`. The process zone is not that day. With the server on UTC, a till opened at 00:05 IDT is the Jerusalem day, and one opened at 11:55 pm in Toronto is still the Toronto day. Reports, the till end-of-day sheet, and the dashboard turn that date into a window at midnight in `branches.timezone`, which the till session carries. A browser in another zone still asks for the branch's day, so a manager in Israel reading a Toronto till sees that till's deals. A cheque reference and a hold date read the same session day. A database with no branches table still opens: the zone is read on the open transaction's own connection, inside a savepoint, and falls back to America/Toronto. A CD- deal reference, and an obligation reference, take that same civil day, read on the posting transaction. 00:04 IDT on 21 Oct is CD-261021.

- **A second teller takes over a till by counting it.** Opening a till that is already open leaves the holder as they were. The incoming teller counts every ledger currency without seeing the book amounts. `GET /api/ledger/till-balances` answers with empty balances, `amountsWithheld`, and the currency codes when the caller does not hold the open session. `POST /api/ledger/till-sessions/handover` turns each currency's difference into CAD at the board mid (the home currency's mid is 1) and adds the absolute values. Over in one currency and short in another do not cancel. CAD 19.99 proceeds. Exactly CAD 20.00 proceeds. CAD 20.01 is refused. The session payload for someone who can close the till includes that handover as a flag. Over CAD 20.00, or a nonzero difference with no usable mid, returns 403 `HANDOVER_APPROVAL_REQUIRED` and the sentence "The count does not match. A supervisor must approve this takeover." The body has no amount. The till stays with the current holder and the balances do not move. A request that carries an approver or a PIN is refused with that same 403 before the PIN is read. The lockout counter does not move. `HANDOVER_APPROVAL_ENABLED` is false. A request that names an approver or a PIN is refused before any PIN check. `branch_manager`, supervisor, and administrator hold `till:handover:approve`. That grant does not turn the path on. The variance is written on the old session as a close count and on the new session as a handover count. The handover count leaves expected and variance off the payload the new holder reads. A caller who does not hold the session does not receive `counted` or `actorId` on `latestCounts`. Each count row stores the board mid used. The audit row `till.session.handover` records the prior session, the close batch, the actor's role, the previous holder, the variance per currency, and, when someone approved, that approver, their role, and the database clock. The same idempotency key replays the stored response only for the same actor and the same request hash. The hash is the counts and a boolean for whether an approver or a PIN field was present. The PIN is not part of the hash. A different actor or a different body is 409. A refused takeover writes `till.handover.refused` with the actor, the till, the session, and the database clock. The first submitted count on that held session is the count that is stored. A later submission from someone without `till:handover:approve` gets the same 403, and the till stays held. A mid-day count by anyone else is still 409 `TILL_HELD`, and the body includes `holderName`. The till shows Take over till when someone else holds the open session. The sheet names the holder's display name, or Unknown when the ledger has none, and says "Expected amounts stay hidden until you save this count." It lists currency codes and, when the server refuses, that exact sentence. It does not collect an approver PIN. While someone else holds the till, the drawer total and the counted figures stay off the screen. Issue #422.

- **A cash move that loses the idempotency race reads the winner on its own connection.** The losing transaction is rolled back and wrote nothing. The replay used to check out a second connection while that one was still held. It now reads the stored movement on the same connection. The same body returns that movement. A different body is still refused. One key is still one movement.

- **A cross receipt names both currencies.** When neither side is the home currency, the receipt Pricing line says "We bought INR, sold USD", and the deal row and the ledger Priced row say "Bought INR, sold USD". USD paid in and INR paid out reverses both sentences. A pair that includes the home currency still says "We bought USD" or "We sold USD" on the receipt and the Priced row, and "Bought USD" or "Sold USD" on the deal row.

- **A serialization retry doubles its wait, then spreads it.** Six attempts. The wait is 25ms, then 50, then 100, and so on, plus a spread as wide as that wait. After the sixth abort every route answers with one sentence: "The ledger is busy. Nothing was saved. Please try again." The database code on that error is still 40001, so the route answers LEDGER_BUSY.

- **An INR sell for USD posts.** On a CAD desk the teller pays in INR and pays out USD. Neither side is the home currency, so the deal is a cross. The desk was sending `customer_sell_foreign` whenever the currency paid in was not home, and the server answered 400, "Transaction direction does not match the currency pair." The server rule is unchanged: home paid in is `customer_buy_foreign`, home paid out is `customer_sell_foreign`, and neither side home is `customer_cross`. The desk now sends that same direction.

- **The menubar clock follows the desk's time format and timezone.** Settings → Time format defaults to 12-hour. The header was a hard-coded 24-hour clock, so 16:05 stayed 16:05. It now uses the same clock as the Audit Trail (`deskTime`). With 12-hour set, 16:05 reads 4:05 pm. With 24-hour set, it stays 16:05. The hour is `settings.timezone` (America/Toronto unless the desk changed it), the zone the localization screen stores, not the browser zone. A stored zone Intl cannot read falls back to the browser zone, then UTC, the same order as the filing offset, so the menubar stays up. The time box is the widest reading for that mode: `12:45 pm` on a 12-hour desk, `23:59` on a 24-hour desk. 9:59 am and 12:45 pm are the same width, and a 24-hour desk is the width of its own time. At 430px and below, the phone header replaces the menubar and that header has no clock.

- **A few sentences no longer use an em dash.** Branch Network says "Drag someone onto a branch to assign them, or onto a till to post them to that drawer." A password the employee set reads "Password set by the employee. Only they know it. Reset issues a new temporary one." When the desk cannot reach the server it says "Server unavailable. Passwords are managed on the live desk." An empty name says "Type their name above. Their username fills in by itself." The Visit title is "Visit Us | Currency Exchange at 69 Yorkville Ave, Toronto | York Foreign Exchange". The description says "Unit 102, footsteps from the Four Seasons Hotel". The lede says "69 Yorkville Avenue, Unit 102, directly across from the Four Seasons Hotel". Getting here says Bloor-Yonge. The quote text and the confirm text drop the em dash in their own commit, for compliance review. The confirm clock and the period after a.m. are unchanged. Each file's count of em dashes and en dashes in visible copy must match its baseline exactly. A new dash fails, and dropping one means the baseline is updated in the same change. Settings is 101, including 18 dashes in the business-profile copy from the Desk name line through the compliance fallback. Those 18 sentences are not reworded here. The built desk at web/app/os.js has its own count, 779, with code comments skipped. This merges after the PIN queue.

- **Public quote replies omit the visitor's phone and name.** Creating a quote returns only the ref, the status, the expiry, and the amounts (`from`, `to`, `amount`, `receive`). Confirming returns only the ref, the status, and the expiry. After confirm the Visit page shows "Show ref <ref> at the desk.", the same line for every text status, because create no longer returns the SMS status. The footer says the held rate is honoured at the desk with this ref. The quote card heading, hint, options, buttons, held line, confirmed line, ref line, limit line, error lines, and footer have no em dash and no en dash. The page title is "Visit Us | Currency Exchange at 69 Yorkville Ave, Toronto | York Foreign Exchange". The meta description says "Unit 102, footsteps from the Four Seasons Hotel". The location lede says "Unit 102, directly across from the Four Seasons Hotel". Getting here says Bloor-Yonge. The hours ranges still use an en dash. The quote text says "Ref <ref>. Show this text at the desk." The confirm text says "Ref <ref> confirmed. <amount> set aside until <time>. See you soon." The confirm clock and the period after a.m. are unchanged. The hold time is 12-hour, like "12:22 am". A confirm inside the cleanup minute does not walk the buckets again. The next confirm after that minute does. The confirmation text goes out only on the first confirm. A shop allows 30 confirms a minute, and only a real site is counted. One client address allows 30 confirms a minute, taken from `clientIp`. Over the limit, the reply and the Visit page both say "Too many tries. Wait a minute and try again." A request with no client address gets a plain error, not an internal sentence. Old rate buckets are dropped after their window, and that walk runs at most once a minute. Production presents every request as 127.0.0.1, so that per-IP bucket is shared until loopback handling in `clientIp` changes. The smaller replies are what stop a guessed ref from revealing who asked. The short Q- ref can still be guessed. An unguessable confirm token is a later change and is not in this one.

- **One ID-type catalogue, and no health card numbers.** The types a
  desk can record are one list, `shared/id-document-types.js`. The
  server requires it and the desk loads the same file. Person types:
  Driver's Licence, Passport, Provincial/Territorial Photo ID, Permanent
  Resident Card (PR Card), Citizenship Card, BC Services Card, and
  National Identity Card. The BC Services Card is photo ID, not a
  health card. The National Identity Card is another country's
  government photo ID card, such as an Emirates ID, so a desk outside
  Canada can record its own country's card. Business types:
  Business Number, Incorporation Certificate, Master Business Licence,
  and Articles of Incorporation. A saved type is stored as the
  catalogue names it. Any other type is 422 `ID_TYPE_NOT_IN_CATALOGUE`,
  and the sentence lists the accepted types. A health card is in the
  list so a stored one still reads, and it is never accepted: adding
  one, or changing a type to one, is 422 `HEALTH_CARD_NOT_ID`, "Health
  cards can't be used as ID. Record a current photo ID." A stored
  health card cannot be edited. It can be removed, and a new ID can be
  added beside it. No read returns a health number: the key is absent
  from one client, the list, and lookup. Search does not match it. The
  saved desk document drops it on save, on read, and on a conflict, and
  the desk drops it from this browser's saved copies when it loads. The
  file, the quick card, the editors, and the printed report say "Health
  card — not accepted as ID" with no number. The KYC register and its
  CSV leave the number empty. LCTR and STR identifier fields fill only
  from a type the catalogue accepts. A health card does not make a file
  identified, and the till's counter record for a health card only is
  `missing`. The register and the ledger say "ID on file" where they
  said "verified". Ontario's Health Cards and Numbers Control Act, 1991
  bars a business outside health care from collecting or using a health
  number, and FINTRAC says not to use a health card where provincial
  law prohibits it. The desk refuses them everywhere, which is stricter
  than the law. Stored numbers are not blanked: that is the owner's
  redaction tool, #134. The posting gate is #108. This replaces #157,
  #100, and #131. The owner asked for it during the freeze, on
  2026-10-19. Write-up: `docs/CLIENT_RECORDS.md`.

- **Settings → Accepted IDs, per shop.** The owner switches each
  catalogue ID type on or off for their shop, in Person and Business
  groups. The list is `legal_entities.accepted_id_types` (migration
  047), catalogue codes. NULL follows the jurisdiction pack, and every
  existing desk is NULL. A save that lands on the pack's own list
  stores NULL again. By default every type the catalogue accepts is
  on, in every pack. A pack can lock a type off with a short legal note
  (`server/src/ledger/id-type-rules.ts`, keyed by the pack's
  jurisdiction). The health card is locked in every pack; Canada's note
  says FINTRAC says not to use a health card where provincial law
  forbids it, and that Ontario's Health Cards and Numbers Control Act
  bars it. `GET /api/clients/accepted-id-types` is every role's, with
  `canChange` true only for the owner. `PUT` takes `{ accepted: codes
  | null }` and is the owner's (`compliance:thresholds`): a manager or
  a teller gets 403, "Only the owner can change which IDs this shop
  accepts.", and nothing changes. Switching on a locked type is 422
  `ID_TYPE_LOCKED` with the note. A list with no person photo ID is 422
  `PHOTO_ID_REQUIRED`, "Keep at least one photo ID switched on."
  Business types may all be off. A change writes
  `desk.id_types.change` naming what went on and off and how many IDs
  on file are a type just switched off, never a document number. Adding
  a document of a switched-off type, or changing one to it, is 422
  `ID_TYPE_NOT_ACCEPTED_HERE`, "This shop doesn't accept {label}. The
  owner can change this in Settings → Accepted IDs." Sending a
  document's own type back, and correcting its number or dates, still
  works. "Not stated" still works. `ID_TYPE_NOT_IN_CATALOGUE` now lists
  this shop's accepted types. A document already on file of a
  switched-off type is not deleted or rewritten: it reads in full,
  keeps its verification status and counter record, and carries a
  `notice`, "This shop no longer accepts {label}. Record another ID at
  the next visit.", which the client file shows quietly. Every ID
  picker (client file, quick card, Record the ID, the ledger's quick
  add) offers only this shop's types; a switched-off type on file stays
  visible as the current value and cannot be chosen again. Locked types
  show a padlock and their note and cannot be switched on. A manager
  sees the list read-only with that sentence. A refused save shows the
  server's sentence and does not say Saved. The owner asked for this on
  2026-10-19.

- **A till PIN in the desk snapshot is not a PIN.** `PUT /api/tenant/state` strips pin fields from `cdos_settings.employees` whether that value is an object or the JSON string the desk saves, including a pin nested inside an entry, and a pin key on the document itself, and does not write it onto a staff record. `GET /api/tenant/state` returns a copy with those same keys removed and does not write. A one-off clean of PINs already stored is a separate change. The save still returns 200, and the body includes `pinsIgnored` with how many were dropped, capped at 40. 0000 is the old no-PIN default: it is stripped and never stored, and it is not counted and does not write an audit row. A snapshot that carried a real PIN writes `settings.staff_pin_ignored`. The codes are staff ids on this desk, duplicates removed, then capped at 40. No digits. A teller who names someone else's `staffId` on `POST /api/staff/pin` gets 403 and nothing is written. A manager may set a PIN only for someone below them, on this desk. An administrator may set someone else's PIN. That PIN stays must-change and writes `pin.set`. A person still sets their own through the same route. `POST /api/auth/switch` still needs a server-set PIN: no hash is 409 `no_pin`, and a manager-issued PIN is 409 `must_change` until that person chooses their own.

- **An owner can issue a till PIN from the desk.** Settings, Employees, open a person, Transaction PIN, Issue a new PIN. The screen sends `POST /api/staff/:staffId/pin` with a JSON content type and `{}`. An empty body is still refused. That request issues a 4-digit PIN. It is shown once, and `pinMustChange` is set, so the person changes it the first time they use it. A manager can issue one for somebody they manage. A teller cannot. Nobody issues their own from that button. A failure on the screen is one of a fixed set of sentences. The screen never repeats the server's words. Anything else, including Bad Request, is "The PIN was not issued. Try again." No connection is "No connection. The PIN was not issued." The JSON parser is unchanged. The button is hidden whenever the server would refuse, including someone of the same rank below owner, and for the signed-in person. The screen ranks a compliance officer with the server, at 2. Remove a team member and delete a desk send no content type when they have no body. My account says: Only you know it. Changing it signs out your other devices. Issuing above your role says "You can only issue a PIN for someone below your role." The PIN is for the same three things in both places: take a till, switch accounts, and void a deal. On a phone the title sits above the PIN, with no empty band between them. My account does not say everyone starts at 0000. A manager issues the first PIN, and the person changes it the first time they use it. The server still refuses 0000. The owner asked for this fix during the freeze, on 2026-10-18.

- **An employee row follows rank.** A change to an employee's role or permissions (`caps`, and a `permissions` object on the same entry) is stored only when that employee ranks strictly below the person who is signed in. The numbers are `ROLE_RANK`, the same table PIN issuing uses. Anyone else gets 403, "Only someone senior to this person can change their role or permissions.", and nothing in that save is written. The refusal writes `settings.pin_rule_refused` and the actor is the signed-in person, not a client field named actingUser. Removing a row says "Only someone senior to this person can remove them." Putting a known person back, including a new row that uses that person's code, staff id, or id, is the rank sentence. The same rule applies to the first copy of an empty list: a teller cannot name the owner as Cashier. The owner is the signed-in role administrator and can change their own row and anyone else's. A browser role and `compliance:thresholds` are not that check. A manager may remove a teller. A manager cannot remove the owner or themselves. A row that only carries a PIN is not a role edit, and the snapshot strip still runs.

- **A manager sees the PIN state, not the switches.** Require PIN to switch account, Require PIN to take a till, Require PIN to void a transaction, and Require PIN on a person's page show On or Off in the ink colour. The line under each is "Only the owner can change this." The owner still has the switches.

- **Require PIN is the owner's.** A non-owner who changes an employee's Require PIN, `pinOnSwitch`, `pinOnTill`, `pinOnVoid`, a `pinHash`, or `pinMustChange` gets 403 and nothing is written. Require PIN says "Only the owner can change whether this person needs a PIN." A PIN hash says "Use Issue a new PIN to give someone a new PIN." The switches and whether a PIN must be changed each have their own sentence. That audit is `settings.pin_owner_refused` and the actor is the signed-in person, not a client field named actingUser. The owner is the signed-in role administrator. Holding `compliance:thresholds` does not make a compliance officer the owner: they are refused on a PIN field, on their own row, and on a manager's row. A non-owner who sets `compliance:thresholds` on caps or permissions gets 403, "Only the owner can grant that permission." Sending the same PIN values back still saves. `POST /api/auth/switch` already requires a four digit PIN for every person. The flag does not turn that off. A four digit `pin` in the snapshot is still stripped when the save is allowed.

- **Cheque fees are the owner's or a manager's.** Sol's rule: the owner and a manager may set the fee, including 0%. A teller, a senior teller, a trainee, and an auditor may not. Who may write `cdos_cheque_schedule_v1` is `canWriteSetting`. Today's default allows a branch manager and a compliance officer. The owner is always allowed, so they cannot be locked out. The table is not stored yet and there is no screen for it. A numeric version that is not current is 409 before the fee refusal. Anyone else gets 403: "Only the owner or a manager can change cheque fees. Ask a manager to make this change." A platform row does not take the save away. A teller's document cannot replace the fee key. A save with no version that would change the fee is 409, with no write and no refusal row. The refusal is `settings.cheque_fee_refused`. A save that lands is `settings.cheque_fee_changed`, with who, when, and the old and new price of each cheque type. Every cashing is priced from the saved schedule, or from the default schedule when none is saved. A type that schedule does not name is 422 CHEQUE_TYPE_UNPRICED and nothing is written. The fee in the request is not the price. A saved 0% still books 0.00. The Fee schedule tab is grey, with the lock at the start of that sentence and the sentence wrapped, and no inputs and no Save, for a teller and for a cashier, before any Save. The phone table uses the same card, padding, Fee % column, and sideways scroll as main. Min fee shows two decimals and the example is the body colour, and its header is $2,000.00. A grouped list for the phone is a later change and is not here. The owner and a manager see the table and Save. The header names whoever is signed in now. A refused Save keeps the typed values and shows one amber line above Save. A stale second save shows a conflict line that stays on screen, with darker text, a 44px Reload, and the typed values kept until Reload loads the server schedule and its version. The Risk select is 44px. A save that lands shows Saved. A low-fee notice is not here. The screen and the server price a cheque fee with the same integer-cent half-up helper. Payroll at 2% of 1,000.25 is 20.01. A float multiply prints 20.00. A face of 1,000.5 is the same 20.01. Fee %, a minimum, and a maximum accept at most 2 decimal places on save. More than that is a 400 that names the field, and the schedule is unchanged. A fee % says "That change didn't save. A fee % can have up to 2 decimals, like 2.25." The check reads the number, so 1e-7 is refused and 1e2 is 100. The Fee % field is text. Clearing it and leaving the field restores the saved percent. The table and the edit state show a stored 2.125 as 2.13, the figure booking uses, so saving another row stores 2.13 for that percent. A percent already stored with more places rounds half up to 2 when the fee is read, and the cheque still books. The cheque route books a face of 1000.5 at 2% as 20.01. A figure the helper cannot read is refused on save and at booking, by the same reader, so a schedule that saves can still be priced. An unreadable figure is not booked as 0.00. Min fee "4." tidies to 4.00, and Fee % "." restores the saved percent. The teller sees "Nothing was cashed. The fee for this cheque type can't be read. The owner or a manager can fix it in Cheques, Fee schedule." The places banner is 13px, outlines the field that broke the rule, and sets aria-invalid. The phone table's sideways scroll stays until the grouped-list change.

- **A new person's username has the shop in it.** On the Employees
  screen, typing a name fills Staff ID / username with the first name
  and the shop's handle: amir.yorkfx. The handle is the shop's site
  handle, or its name, letters and digits only. If that is taken, the
  last initial is added (amirs.yorkfx), then a number (amir2.yorkfx).
  The server picks it and checks it against every desk, not only this
  one (`GET /api/staff/username`, `server/src/auth/username.ts`). The
  manager can type a different one. The screen says whether it is free,
  and the create route checks it again: a username another desk holds
  is 409 with the next free one, and one in the shape of a CurrencyDesk
  ID is 400. Once the sign-in exists the username is fixed on the
  screen. A username typed on a profile that already belongs to
  somebody else does not make their account this person's: the profile
  shows no sign-in, and offers no reset, disable, block, or PIN for
  that other account. An account is the profile's once its sign-in was
  created from that profile, or when the profile predates usernames. A person can have a work email on file (`staff_users.email`,
  migration 046). It is a contact, not a sign-in name. Creating a
  sign-in no longer asks the manager for a password. The server issues
  a temporary one and emails it to the work email, with the username
  and the sign-in link. With no work email, the temporary password is
  shown once to be read out. A work email edited after the sign-in
  exists is saved on the server, and the next invitation goes there.
  Before this, a name-style id at any desk but York could not sign in:
  the sign-in screen does not name a desk, and the server looked in
  York. When the caller names no desk, sign-in now looks at York first
  and then on every desk. A caller that names a desk gets that desk
  only. Only a name that exists once signs in, so an older id that two
  desks both hold signs in nowhere. York's older ids, like a.singh, keep
  working. A username sign-in is still password-only; the work email
  does not add an emailed code. Reset password on the screen still
  takes a password the manager types. Forgot password does not use the
  work email yet. The owner authorised this pull request during the
  freeze, on 2026-10-18.

- **Owner-only settings stay with the owner.** Non-owners may change
  an allowlist of desk fields their own screens write (their account,
  the people a sign-in adopts, and the manager's app settings). A
  manager may also change the default spread. Every other field in
  the desk settings (shop, compliance including the large-cash line,
  localization, billing, hours and timezone, role presets, and the
  handoff count) is the owner's. A teller who sends a different
  default spread is refused, audited, and the stored spread is kept.
  A different value on `PUT /api/tenant/state` is 403, an audit row, and
  nothing in that save is written. An equal value, or a key the client
  left out, is not a change: the stored value stays and the rest saves.
  Sign-in does not upload the derived role presets or billing plan.
  A refusal of any other save reloads the stored desk and saving
  continues. Settings search hides the owner-only tabs. The settings
  rail follows the signed-in role, so a manager still sees it after a
  teller has rewritten the shared preset. Rates & fees shows a field
  the person cannot change as a grey value with a lock, before they
  type. The default spread stays editable for a manager and the owner,
  and that row says a manager or the owner can change it. Every other
  price on that screen is the owner's, and the row says only the owner
  can change it. A teller has nothing to edit there, so there is no
  Save. A manager sees one line: only the owner can change most of
  these, and that they can change the default spread. A teller sees
  one line: only the owner can change rates and fees, and to ask the
  owner or a manager. A locked amount shows two decimals. A Rates &
  fees save the server still refuses keeps what was typed, repeats
  that person's line above Save, and does not toast or show an error
  code. The stored
  desk is put back underneath so other saves continue. A manager
  cannot move the threshold.
  `PUT /api/ledger/desk-thresholds` was already limited to the owner.
  Only the owner-only refusal (`forbidden`) reloads and keeps saving.
  A cheque fee refusal still stops the autosave. The Fee schedule Save
  sends what the autosave sends, so a manager's fee save is not refused
  over the role presets.

- **The desk fits a phone.** At 430px wide and under, a window fills
  the desk instead of floating as a desktop panel. A compact header
  shows the shop name, whether the till is open, and the profile
  button. With no shop logo set, that header has no placeholder box.
  A bottom bar opens Rates, Ledger, Clients, Till, and More.
  The active window is solid. Any window that is not the active one
  is not shown, so the app behind does not read through the cards.
  An unselected tab is #6B6760, 12px on a 16px line, weight 500.
  The selected tab is that app's colour at weight 700, with a 32px
  marker along the top of the tab. The bar is 64px, white, with a
  1px top border and no shadow. A phone draws no
  desktop window chrome: no traffic lights, no title bar, no
  window-title dot, no top icon menu, no logo or store row, no
  dashed Your logo box, and no resize grip. The till line keeps its own open or closed mark.
  More uses the colour of the app it
  opened. When More itself is showing, that colour is #17140F. More lists the other apps that role can already open. There is no
  floating + on a phone. New transaction stays on the ledger, and
  New contact stays where it already was. The header till dot is
  the open session: 8px, #157A3E, with a 2px white ring. The green
  marks drawn into the Ledger and Till icons are artwork, and the
  phone tabs do not use them. The
  module tabs, the menu bar, the shop row, and the store and ID
  rail are hidden. The wordmark, the clock, and the account name
  stay off the phone. A card that holds a table scrolls sideways,
  and the right edge fades. Rounded clips,
  photos, and bars stay clipped. Settings stacks its list above the
  form. Sign-in and the station picker stay on the screen. The window
  title bar is hidden, so the app uses that room. In-app tabs stay.
  A dialog keeps its own header and close, and on a phone it stops
  above the bottom bar. The New transaction sheet is the exception:
  it fills the phone and covers the bar, and the post button stays
  on the sheet. The Cash Drawer header stacks: the title
  and the till on one line, the status under that, the amount, then
  Move cash and Vault. Its tabs scroll, with a fade where the last
  one continues. A ledger reference and a client name stay on one
  line, and their buttons move to the next row. A wide table keeps
  each cell on one line and scrolls inside its card. The desktop
  resize grip is hidden. The rate board leads with its currency rows,
  already drawn. The cash-drawer count keeps its currency chips and
  Save count on screen. The whole Cash drawer scrolls as one column,
  so the header, the session line, and the hand-off scroll away and
  the denomination rows use that room. The count panel stays a solid
  sticky panel pinned directly above the bottom bar, with nothing
  drawn behind it. The list ends with room for that panel, the
  bar, and 16px, so the last denomination can scroll clear of the
  panel. An uncounted drawer says "Not counted"
  rather than a lone dash — the ledger amount stays on the "In drawer"
  pill, because a zero would claim the drawer was counted empty.
  The ledger search is one line, with its help mark in that line.
  The compliance header stacks Screening, Reportable, and Structuring.
  Screening reads Not connected. Wider than 430px, the desk is
  unchanged: the dots stay 12px, and the module tab bar ends before
  the store and ID buttons.
- **New transaction on a phone.** Under 600px the dialog is a
  full-screen sheet, one column. The type names are one scrolling
  row of pills, and the selected pill is in view when the sheet
  opens. That row scrolls away with the fields. The customer search
  is one row: icon, name, clear. The suggestion list closes when
  focus leaves it. When the customer needs identification, the sheet
  shows one row, "ID needed for this amount", and "Record the ID".
  That opens the client file's identity editor (type, number, issued,
  expiry, and the scan) and saves the document on the server, then
  returns to the deal. The phone does not keep a type and number that
  exist only in this browser. The deal ticket follows the fields in
  the same scroll. The quote button and the post button stay on
  screen for the whole sheet, including while the amount is focused
  and while the keyboard is open. The X is 44px. If the ticket has
  anything entered, the X asks "Discard this deal?" before it closes.
  Swap and Override are 44px targets, and the swap control is 44×44
  on the rate line. The customer clear control is 44px. Text quote
  is hidden unless SMS is configured, and the $6.99 verify nudge is
  hidden while Persona is off. An incomplete deal says "N steps
  left" and stays tappable; tapping it scrolls to the first missing
  item and marks it. The checklist says "ID not recorded yet" and
  offers Record the ID. Rates show four decimals. Ticket amounts
  include the currency code. The amount the customer receives is
  the text colour in the field and white on the dark ticket. Green
  stays on the margin. Purpose and source of funds stay in the ordinary
  border until the cashier leaves an empty field. The "Authoritative
  ledger record" heading is hidden; the two fields stay, because
  the server still requires them. The checklist names them "Purpose
  and source of funds" with "Needed for this amount", and tapping
  that line is a 44px target, and tapping it scrolls to the fields
  and focuses the first. Before you post, the Ready count, the
  date, and the rate line use the phone ink #6B6760. The buy
  and sell badge reads "We buy" or "We sell", blue on pale blue and
  purple on pale purple. Exchange, Margin, Before you post, the
  steps-left count, and the rate line are 13px sans, sentence case.
  Mono stays on references. A date reads
  like "Oct 11, 2026", including the header and an ID expiry. The
  amount field keeps what was typed. The customer stats read "ID on file"
  and "Last {n} days". The type row keeps a 16px inset and fades the pills
  at the right edge. Record the ID is one column, so the ID type is
  not cut off. Its subtitle is "Type, number and expiry". Customer,
  the amounts, the rate, and the required fields are the full width of
  the form and at least 44px tall. The
  text in those fields is 16px, so the phone does not zoom in when
  a cashier taps one. A long value ends in an ellipsis. At 1280 the
  dialog is the same two columns as before this phone work. Text
  quote still shows, an incomplete deal still says "N to complete"
  and stays disabled, and the ledger heading still shows. The ID
  row, the discard question, and the phone footer are not on that
  dialog.
- **Philippines pack `pack-ph-v1` (draft).** A new Philippines desk
  opens on this pack, in PHP. Existing desks do not move. Money
  changing and remittance are identified above 5,000 PHP. Other
  occasional deals are identified above 100,000 PHP. A single deal
  over 500,000 PHP is flagged as a covered transaction. Deals in one
  banking day are not summed. The stricter reading, a banking-day
  total under RA 11521 section 2, is listed. The till does not add
  the day. A cash payout over 500,000 PHP, and a
  sale of foreign currency over 10,000 USD, are refused. The desk
  does not file to the AMLC. No sanctions list is loaded. The desk
  says screening is not connected. It does not name a sanctions
  list, and it does not show a hit count or a seeded subject. It
  says Philippine law requires the owner to screen clients and
  counterparties, including against the ATC list, and on a match to
  freeze without delay, tell the AMLC the same day, and file an
  STR. The owner does this outside the desk.
  The website stays Not live. Canada is the only Live country.
  Write-up: `docs/PHILIPPINES_PACK.md`.
- The compiled-OS production slice is closed on `main` (`90a3890`, #43).
  Live `/login` and `/app` serve `/web/app/os.js`. Re-verified 2026-08-17
  at `f31cf21` (#44).
- **Engineering standards audit** of `main` at `f31cf21` is recorded in
  `docs/STANDARDS_AUDIT.md` (2026-09-04). Docs only — no product slice
  opened at that stamp. Issue **#31** (one-shot platform-admin bootstrap)
  has since landed in code. Audit Slice D (honest public health) landed
  a database read on the public probe. That read now lives on
  `GET /api/health/deep`. Public `GET /api/health` is process-up only.
  Audit Slice E (quote door matches the book) has landed:
  `POST /api/quotes` validates currency as an uppercase ISO-style
  3-letter code, not a four-way CAD/USD/EUR/GBP enum. A desk that can
  float PHP can quote it. Pack pair rules and `assertTradeable` are
  unchanged.
  Audit Slice F (storefront holds are decimal) has landed:
  `rate_quotes` amounts/rates and `rate_boards` margins are
  `numeric` (money 2dp, rates/margins 12dp). The SMS quote path and
  the public board display price with `decimal.js`, once. jsonb board
  mids remain JS numbers — parked with the rest of that audit finding.
  Audit Slice B (platform MFA) has landed: a platform-operator sign-in
  at `/admin` requires TOTP after enrollment. The first sign-in enrolls
  (otpauth URI shown once, backup codes stored only as scrypt hashes).
  Desk `/login` is still password-only.
  Password guesses on that door are limited: five wrong passwords on
  one account, or twenty from one address, inside fifteen minutes, and
  the next answer is "Too many tries. Try again in N minutes." The
  count is a Postgres row, so a restart does not clear it. An unknown
  staff id gets the same sentence, on the clock of the desk's first
  (oldest) branch. The emailed-code step answers with
  the same words, in the same time, for an unknown id and a wrong code,
  and it will not check a code unless this browser already passed the
  password (a server-side marker). If `RESEND_API_KEY` or `EMAIL_FROM`
  is missing in production, the send is refused and the code is not
  written to the log.

- **Signup mobile on the admin call** — the number `placeOutboundCall`
  dials is `enquiries.details.phone`. The mobile typed while opening a
  desk lives on `tenants.setup`. When a Canada desk signs up or launches
  and that enquiry phone is empty, the setup mobile is copied onto it
  (local +1, ten digits — the shape the early-access form already
  stores). A number already there is left alone. Signup and launch do
  not dial. The applications list in admin shows that the mobile is on
  the call path; the same shop record is where the call is placed, and
  where the confirmation and transcript appear. A recording URL is not
  stored or shown. Empty transcript until the provider sends one.
  Existing gates are unchanged: admin trigger, kill switch, consent,
  research review, hours.

- **Sanctions screening is not connected.** The Compliance screen
  used to match client names against a sample of ten fictional
  names and present the result as OFAC, UN and OSFI screening. That
  list is gone. The compliance screens do not name those lists and
  do not show a seeded subject as a result. The Screening tab says
  screening is not connected
  and that the owner checks their government's official lists.
  Settings shows that same sentence. The Compliance header tile and
  the dashboard tile say not connected, and neither shows a count.
  A hit count of zero is not shown, because zero would read as
  "all clear". The built bundle Render serves has no hits count
  and no "screened against OFAC, UN and OSFI" sentence. The sample
  wires (t1–t4, including the $14,200 transfer) are not filings,
  aggregates, or a cross-border report on the compliance surfaces.
  The sample beneficiaries are not listed on a client file. Saving
  a contact does not mark it verified and does not invent an
  address or an ID number. The client file shows the stored
  identity-check status for that client. A teller can start a check
  there. That status does not mark the client verified. Settings billing does not show a check count
  or a charge.
  The Texts journey does not say an identity check was sent. Persona
  is not connected.
  `sanctionsListShips()` stays false for the Philippines
  (`pack-ph-v1`), Singapore (`pack-sg-v1`) and Hong Kong
  (`pack-hk-v1`), and it is false for every other pack as well.
  Those three still add their own duty under the sentence. That
  duty does not name a sanctions list. A teller sees that
  not-connected state on the Compliance window: the Screening
  tile reads not connected and shows no count. The Dashboard
  sanctions tile, which an owner opens, reads not connected and
  shows no count. A cashier's dock does not include the Dashboard.
  The Store roadmap card for Compliance AI Pro is tagged
  Planned. It says screening is not connected yet. It does not
  say the screen is live. No list is fetched
  and no name is matched.

- **European Union desks can open on the 2027 AMLR pack.**
  `pack-eu-v2` ("EU AMLR 2027") follows Regulation (EU) 2024/1624,
  which applies from 10 July 2027. Cash of at least 3,000 EUR needs
  identification. An occasional transaction of at least 10,000 EUR,
  and a transfer of funds of at least 1,000 EUR, need customer due
  diligence. Suspicious activity goes to the national financial
  intelligence unit at any amount. There is no EU large-cash report.
  Records are kept 5 years. Until 10 July 2027 the desk shows that
  these are the 2027 rules and that current national law still
  governs. `pack-eu-v1` is not edited. A desk already on it stays
  there until the owner opts in. New European Union signups open on
  version 2, in euros. Non-euro member states are a later local
  layer. Detail, sources, and the gaps: `docs/EU_AMLR_PACK.md`.

- **Australia opens on pack-au-v2.** A new Australian desk is given
  `pack-au-v2`. A desk already on `pack-au-v1` stays there until an
  owner opts in (`POST /api/ledger/jurisdiction-pack/au-v2`). Opt-in
  does not rewrite posted deals and does not clear the desk's own
  identification number. Currency exchange is customer due diligence
  at or above A$1,000 (Act s.39E items 9 and 10). Remittance and
  electronic transfer are every deal. A threshold transaction is
  physical currency of A$10,000 or more received or paid, one
  transaction, due in 10 business days. Suspicious matters are 24
  hours for terrorism financing and 3 business days otherwise. The
  international value transfer report (IVTS, formerly IFTI) is in the
  catalogue. Records stay 7 years. The annual compliance report is
  listed and not prepared by the till. Filing to AUSTRAC is not
  automated. Detail, sources, and gaps: `docs/AUSTRALIA_PACK.md`.

- **Country rules packs can hold the rule as written.** A pack stores
  an identification line for each of foreign exchange, remittance,
  electronic funds transfer, and virtual currency. Null on that line
  means the kind of deal has no line; zero means every deal of that
  kind. Each line also stores whether the amount is "at or above" or
  "more than", a due-diligence level (identify, customer due diligence,
  or enhanced), and whether it applies to cash only. A report row stores
  a filing deadline (immediately, a count of hours, before the deal is
  carried out, by a day of the next month, or a count of calendar or
  business days), how deals are added together (a fixed 24-hour window,
  a calendar month, a rolling number of days, one banking day, or not
  at all), whether the threshold is "at or above" or "more than", which
  direction of cash it covers, whether it counts cash only, and the
  currency the threshold is written in. A baseline threshold written
  in US dollars is converted at the newest market snapshot. The six
  country packs seeded before Serbia still state their thresholds in
  home currency, with the new fields at their defaults, and they keep
  the numbers they had. Serbia is a seventh country pack
  (`pack-rs-v1`): the lines are written in euros and the book is
  dinars. Those euro lines convert at the NBS middle rate for the
  Belgrade day, from `nbs_middle_rates`, and not at the market
  snapshot. A country
  with no pack is not given Canada's, and it is not paused. It
  operates under `pack-intl-v1`, an international baseline that is not
  a country. A signup that names Canada and leaves home currency blank
  still opens on the Canada pack and a CAD rate board, so the first
  quote can be priced. A baseline desk that names a home currency keeps
  it. One that names none keeps its books in USD and opens a USD rate
  board. The baseline identifies a cash foreign exchange at 3,000 USD
  or more, and a remittance, electronic transfer, or virtual-currency
  deal at 1,000 USD or more. Full due diligence and the large-cash
  record are 10,000 USD or more in a fixed 24-hour window. That record
  is internal; the desk checks whether its own authority wants a
  report. A suspicious transaction has no amount and is due
  immediately, to the country's financial intelligence unit. Terrorist
  or sanctioned property stops the deal and is reported immediately.
  No sanctions list ships with the pack. Records are kept five years.
  The regulator field is empty. USD lines convert to the desk's home
  currency at the newest market snapshot (CAD per 1 unit, the same
  source the rate sync stores), rounded down to the cent, and that
  rate and its timestamp are written on the deal.   The same conversion
  is what the till reads for the identification line and the large-cash
  line, and what the transfer form reads for the remittance line
  (1,000 USD). The shop's board mid is not used. A missing snapshot, one
  older than 24 hours, or a missing mid leaves those lines
  unset, so identification and the purpose and source of funds are
  required on every deal. When the line is already in the home
  currency, no snapshot is required. The till and Settings say "We
  don't have rules for your country yet. These are the international
  anti-money-laundering rules. Please check they match your country's
  laws." Compliance names the pack International baseline (FATF),
  names no regulator (the country's financial intelligence unit), and
  lists Large cash record (CASH-RECORD), Suspicious transaction
  (SUSPICIOUS), and Terrorist or sanctioned property
  (SANCTIONS-STOP). Each money line is a plain sentence. A desk
  following the baseline reads the converted home amount and the
  US-dollar figure it came from. A stricter line names the desk's
  own figure and the converted baseline separately; the US-dollar
  source sits on that converted pack value, not on the owner's
  lower number. A looser line names the same converted baseline.
  A missing or stale rate says identification is required on every
  deal. The screen does not fill a baseline desk in with Canada,
  FINTRAC, or the unconverted 3,000 and 10,000. The new-transfer
  form treats the typed amount as the desk's home currency. A send
  is that amount plus the fee; a receive is the payout. The binding
  line is the lower of the remittance line and the desk's own
  identification line. No line, or no fresh rate, means identification
  is required. A desk already on the Canada pack version 1 still
  identifies at that pack's single line, in Canadian dollars. A new
  Canada desk opens on version 2. See docs/CANADA_PACK.md.
  The threshold editors stay available. A void, a cheque
  clearance or return, and an obligation settlement or write-off still
  post, and they keep the pack the original deal was stamped with.
  Vault and till cash movements still post. Migration 028 points a
  CAD, empty, or null home currency at the Canada pack and stores CAD
  where it was blank. Every other home currency is pointed at the
  baseline and keeps its currency. The known-wrong country packs are
  not assigned by that backfill.

- **Canada pack version 2 (`pack-ca-v2`).** New Canada desks open on
  it. A desk already on `pack-ca-v1`, including the York seed, stays
  there until an owner opts in from Compliance, on the Jurisdiction
  tab. The move is one way. It does not rewrite posted deals and it
  does not change the desk's own identification number. Version 2
  identifies a foreign exchange and a money order at CAD 3,000, and a
  remittance, an electronic funds transfer, or virtual currency at
  CAD 1,000. A looser desk number can replace the 3,000 lines. It
  cannot raise the 1,000 lines. A large cash report is cash received,
  due within 15 calendar days. The 24-hour total includes every
  amount in the rolling 24 hours before the deal, on three axes
  that are not mixed: conducted by, on behalf
  of, and for the benefit of. Identity is also required when that
  total reaches CAD 10,000, including a receipt that is under the
  identification line on its own. An electronic funds transfer report
  and a large virtual currency report are due within 5 working days.
  The listed person or entity property report is immediate. It is
  property of a listed person or a terrorist group, not a country
  sanctions stop. At a foreign exchange of CAD 3,000 or more the
  ticket needs the customer's name, address, occupation, and date of
  birth. A remittance at CAD 1,000 or more stores the beneficiary's
  name and address on the ledger. The counter does not book virtual
  currency. Ministerial directives stay a free-text note. A full
  compliance program, a politically exposed person check at an
  electronic transfer of CAD 100,000, and a business relationship on
  the second verification are not in this pack. Working days are
  Monday to Friday. Statutory holidays are not skipped. Citations,
  the opt-in, and those gaps are in docs/CANADA_PACK.md.

- **Serbia (`pack-rs-v1`).** The first Serbia pack. An authorised
  exchange office (Article 4(1)(2) of the anti-money-laundering law).
  The National Bank of Serbia supervises those offices (Article 109).
  APML is the financial intelligence unit. A new desk that picks
  Serbia opens on this pack, in dinars, regulator shown as NBS / APML.
  A desk already open is not moved. Exchange identification is 5,000
  EUR or more, before the deal (Articles 8(2) and 10). A transfer is
  more than 1,000 EUR (Article 8(1)(3)). Virtual currency uses the
  general occasional line, 15,000 EUR or more. Cash of 15,000 EUR or
  more is reported to APML immediately and at latest within 3 days,
  and is not added to other deals (Article 47(1)). A suspicion report
  is due before the deal (Article 47(2)). The teller can stop the
  attempt. The desk saves a draft and an audit row, and does not post.
  It does not send the draft to APML, and it does not spot suspicion
  on its own. A later attempt without the stop can still post. Euro
  amounts convert at the NBS official middle rate for the Belgrade
  calendar day, from `nbs_middle_rates`, rounded down to the cent.
  The desk does not read `market_rates` for that conversion and does
  not fetch the bank. No row for that day refuses an unidentified
  customer and does not claim the euro line was met. The deal stores
  `nbs_middle` or `none`, the rate, and when the row was stored. A sale of 50 or 100 US dollar notes records the
  customer's name, JMBG or passport number, and the serial number of
  each note. A counter marked airside or inside a casino requires
  that name and number on every cash buy and sell. Records are kept
  five years (Article 95). The pack does not delete them and does not
  add the extra five years an authority can order. Migration 033.
  029, 031, and 034 are already on main. 027 and 030 are still open
  drafts. Sources, the article table, and the gaps: `docs/SERBIA_PACK.md`.

- **United Kingdom desks open on pack-gb-v2.** The Money Laundering
  Regulations 2017, sterling figures in force from 30 June 2026
  (SI 2026/621): customer due diligence on an occasional transaction
  of £12,000 or more, and on a transfer of funds of more than £800.
  There is no large-cash report. A suspicious activity report goes to
  the NCA (UKFIU), with no amount, as soon as is practicable. HMRC
  supervises the business. Records are kept five years. `pack-gb-v1`
  is not edited. A desk already on it stays there until an
  administrator opts in. Posted deals keep the pack they were stamped
  with. A number the desk types can still be stricter. It cannot
  raise the £12,000 occasional floor or the £800 transfer floor. The full
  article table, the sources, and the gaps are `docs/UK_PACK.md`.
  Migration 035. 029, 031, 033, and 034 are already on main. 027 and
  030 are still open drafts, so 035 stays.

- **India pack** — a new desk that signs up as India opens on
  `pack-in-v1` (migration 037). Home currency INR. Regulator string
  `RBI / FIU-IND`. A cash transaction report flags a single cash deal
  more than 10 lakh rupees, comparator `gt`. Exactly 10 lakh is not a
  report. Connected cash in an Asia/Kolkata calendar month is not
  summed yet. `indiaCtrFindings` can group one customer across that
  month, and nothing calls it. The desk must check those deals. The
  report is due by the 15th of the next month. Walk-in customer due
  diligence is 50,000 rupees or more. A remittance or electronic transfer is every
  deal. A suspicious report is stored as 7 business days, with no
  holiday calendar. Cross-border wires (more than 5 lakh, monthly) and
  counterfeit notes are catalogue rows. The till cannot mark a
  counterfeit note and does not file to FINNET. Cash taken for a sale
  of foreign exchange at 50,000 rupees or more is refused. The resident
  USD 1,000 cash payout is not enforced. Records say 5 years. Existing
  desks are not moved. The website does not call India Live. Detail:
  `docs/INDIA_PACK.md`.
  029, 031, 033, 034, 035, and 036 are already on main, so 037 stays.
  027 and 030 are still open drafts.

- **First-run tour** — the first time someone reaches the desk, a
  skippable walk-through points at the real screens. The tour does not
  open or raise a window. A step runs only when that window is already
  open and in front; until then the card offers a button (Open the till,
  Open the dashboard) and only that click opens it. The card sits in a
  gap so the shop figures, the drawer, the count, and the file list stay
  readable. Skip and Open sit off the desk's own controls, and the card
  moves if one appears underneath them (a sealed-copy button, for
  example). Skip stays on the card. An owner is shown the shop,
  then clients, then the file folder on a customer record (identification
  standing, the papers filed there, and search). Anyone else is shown the
  cash drawer: the till, then the count — and only if that app is on their
  dock. Reconcile and close is not a step: that panel is the close, and
  with no count saved it shows an error. The tour does not count, post,
  or close cash. A step whose screen is not there is left out; the tour
  does not add a screen, a dock icon, or a second dashboard. Skip or
  finish is stored per person in the desk preference document
  (`cdos_tour_v1`), the same save that keeps the rest of the desk across
  a refresh. It does not file a paper and does not change identification
  standing.

- **Product-demo desk** — York FX can be opened as a lived-in shop for a
  meeting. Staff id `demo` is created on that tenant if missing; the
  password is stamped only from `DEMO_STAFF_BOOTSTRAP` and is never
  overwritten on a later boot. `DEMO_POPULATE=1` posts a small already-
  saved history through the real quote / ledger / client-record
  services (CAD↔USD/EUR), only when `tnt-yorkfx` still has
  `siteSlug=yorkfx`. It also states a vault opening position (CAD
  40,000, USD 20,000, EUR 10,000, GBP 5,000) once, so a float comes
  out of the safe. A book that already has its history and has never
  stated a vault position still gets that count. A later boot does
  not add it again once the safe has been counted. Login
  is `/login` → `/app`, not `/admin`. How to run it: `docs/DEMO_DESK.md`.

- **PR #30** — caller-safe lead dossier (growth pipeline). Still open.
  Not merge-ready: conflicts with `main` (`docs/HANDOFF_GROWTH_PIPELINE.md`
  was deleted in #40), and its CI is from 2026-08-06 (pre-governance).
  Outside the locked compiled-OS slice. The audit recommends park/close.

The Phase 1 repository cleanup is complete: governance, the security
cherry-pick, deterministic deletions, and documentation consolidation have
all landed. The nine unreferenced YorkFX media files rated LOW-MED were
deliberately retained until external hot-linking can be ruled out.

- **Every desk has a cheque schedule.** Migration 045 writes the default where the desk has none. A stored null, an empty string, `[]`, or a value that is not a non-empty JSON array is missing, and the default is written. A schedule already stored, including 0%, is left byte for byte. Each desk that changes gets one audit row, actor `system migration`, action `cheque.schedule_backfill`, with the value before and the value after. A second run writes none. Signup, onboarding, an admin creating a desk, the platform tenant, and the York FX seed write that same default when the desk is created, and they do not replace a schedule that is already there. A boot that fills a missing schedule writes one audit row, actor `system seed`, action `cheque.schedule_backfill`, with the value before and the value after. A boot that finds a schedule already stored writes none. A browser opens the desk as new only when `cdos_settings` is missing and there are no rows and no clients. A blank `cdos_settings` is missing. The schedule and a tour flag do not count as records. It writes the shop name and the empty cash, keeps the stored keys, and leaves the rate board in place. A desk that has rows, clients, or a saved `cdos_settings` opens as the saved desk, so those records are not replaced with empty.

## Known high-priority engineering risks (unresolved)

1. **Resend API key rotation** (issue #32) — the key passed through chat;
   rotation cannot be verified from the repo. Open until confirmed rotated.
2. **Canadian compliance valuation** (issue #631) — changed in code on
   8 December 2026 and not yet reviewed by Compliance. A Canadian desk now
   measures the 3,000 line, the 10,000 line and the 24-hour total at the
   Bank of Canada's daily rate, on both the frozen-quote post and the direct
   post, and stores that value as `cash_in_home`. The deal's price stays at
   the board rate. The screen takes the value from the server's preview and
   no longer values foreign cash one for one. See the entry at the top of
   this file. Still open: Compliance has not ruled on a stale bank rate
   (a late feed against a currency the bank stopped publishing), and until
   it does a stale rate is valued both ways and the higher figure is used.
   It stays a launch blocker until Compliance clears it and it is verified
   on staging.
3. **Embedded database differs from Postgres** (issue #404) — PGlite still
   runs the boot DDL and selected migrations rather than the complete list.
   The default server test command fails account switching because
   `ledger_till_sessions` is absent; the same switch tests pass with a
   disposable `TEST_DATABASE_URL`. Two sweep suites also require that URL
   even in the default run. Embedded-only results are not proof of the
   production schema or financial paths.

Issue **#34** (multi-till/workspace resolution) is closed in code: an
unscoped ledger, quote or client-records call uses the workspace stamped
on the session (first till at the user's home branch at sign-in; updated
by `POST /api/ledger/till-selection`). `x-workspace-id` still names a
till for that request and is SCOPE_DENIED when out of scope. Adding a
till no longer denies existing callers. The day-at-the-desk seam spec
trades on its own till and no longer needs a `zz-` filename prefix.

Issue **#31** (`PLATFORM_ADMIN_BOOTSTRAP` re-set the operator password on
every boot) is closed in code: `ensurePlatformAdmin` creates a missing
account and never overwrites `passwordHash` / `mustChangePassword` /
`passwordUpdatedAt`. The env var should still be removed from Render after
first sign-in so the plaintext is not left in the host environment.

Public `GET /api/health` is process-up only. It returns `{ ok: true, service: "currencydesk-server" }` and does not query the database, so Render's probe does not keep the database awake. It stays 200 while the process is up, including when the database cannot answer. Render `healthCheckPath` still points at `/api/health`.

`GET /api/health/deep` runs the trivial tenant read and returns `commit` (the first 7 characters of `RENDER_GIT_COMMIT`, or `unknown` when that variable is unset) and `lastMigration` (the newest applied id in `schema_migrations`, or null when that read fails, including a connect failure, or Postgres cancels it). On Postgres that read sets `statement_timeout` to 1000 ms, so the server cancels it and frees the connection. PGlite stops waiting after 1 second in the process. When the tenant read fails the deep check is **503** `{ ok: false, error: "database", commit, lastMigration: null }`. The body does not include the database error. On staging the shared door opens this route with no session: `STAGING` exactly `1`, and the process hostname and the request Host are staging hosts. `x-forwarded-host` is ignored. On live the route needs the owner permission `team:manage`. Any other platform role is 403 `{error}` only. A request with no session cookie is 401 before a session lookup, and that body has no commit or migration fields. A live host stays closed when `STAGING` is set. The deep result, including a 503, is kept in memory for 30 seconds. Release Manager and QA check a staging deploy with `GET /api/health/deep` on the staging host. A live promote is checked without signing in: the deployed commit comes from Render's deploy status, and the migration is the one staging reports for that same commit. A platform admin can still call this path on live. `/api/admin/health` remains the authenticated narrative dashboard. The migration runner logs `opening database` before its first query and `migration applied: <id>` for each migration it applies. A second run logs no applied line.

## Next engineering priorities (ordered)

1. The Shop-Ready Core walkthrough — prove the milestone loop end to end
   **on a newly provisioned shop**, carrying the onboarding session through
   rates, opening cash, trading, KYC/compliance and reconciliation to close.
   `tests/e2e/fresh-shop-day.spec.ts` (8 December) now does the provisioning,
   opening cash, trading, one compliance refusal and the reconciled close on
   a new shop. Still to add to it: the owner's own rate board, a client file
   with an ID document, the strong room, and a remittance and a cheque.
   Keep the existing demo-shift gate and compare the new shop's closing
   balance with an independent tally of its opening cash and movements.
   The operator file folder is no longer the gap in that loop: opening a
   client shows the papers filed for them, searchable, from the database,
   and where they stand (`unverified` / `identified` / `expired` /
   `verified`). The identification and large-cash lines stay the pack's.
   The platform desk tile counts those customers and that standing from
   `desk_clients`, not from the browser blob.
2. Have Compliance review the Canadian valuation change (#631) and rule on
   a stale Bank of Canada rate before treating that walkthrough as evidence
   for a real Canadian shop opening.

## Last reviewed

**2026-12-11**, the server owns the deal fee: pricing fee and fee charged kept, fee changes audited, discount warning or supervisor PIN, Canadian lines count the fee (CD-14, #457, migration 101).

**2026-12-11**, a PIN proves one action, once: step-up tokens (CD-140, PR 2; re-cuts #674 onto staging, migration 099).

**2026-12-11**, maker and checker are two people on a till takeover (CD-140, PR 1; re-cuts #673 onto staging, migration 098).

**2026-12-10**, the New deal pop-up starts on the v2.8 layout: kind chip, gives and gets with the flip dot, what the amount needs, the strip.

**2026-12-10**, Locations for the owner from the shop name, and the top-bar till is a till switcher.

**2026-12-10**, a locked desk is locked on the server: the session is marked, its work is refused until the same person's PIN, and a fresh tab opens on the lock.

**2026-12-10**, deals on hold are kept by the server for the person who left them, and Settings has Deals with how long they are kept.

**2026-12-10**, Home and the tools bar: a deal flies to On hold, Skip all sends the cards into the bell, and the bell's tray has quick decisions.

**2026-12-10**, Home and the rates menu: three more Home cards from real records, Lock for a busy hour, the ticker's sell and buy rate, the feed's last pull, and a total in Search.

**2026-12-10**, dock: on a desktop it holds the apps you live in; Cash drawer and the assistant are on the tools bar, Settings is in the power menu.

**2026-12-10**, Search: before anything is typed it lists the customers of the newest deals.

**2026-12-10**, New transaction in the Ledger opens the same pop-up over the desk; on a short screen the form keeps its full height.

**2026-12-10**, desk tools: Cash drawer opens a short menu of what a person does with a drawer, ending with Open Cash drawer.

**2026-12-10**, Search: a customer can start a deal from it, and a Needs attention chip lists what Home lists.

**2026-12-10**, New deal: a pop-up over the desk from the tools bar, and a started deal that is left goes on hold on the tools bar.

**2026-12-10**, account menu: the people list names the till a person is on, from the ledger's open sessions only.

**2026-12-10**, tenant bar: the rate badge is a button that says how rates update and what the ticker shows, with the rates menu under it.

**2026-12-10**, desk layout: each person sets where the dock sits, how long the rate ticker runs and how big the words are, from the desk menu or Settings.

**2026-12-10**, top bar: the CurrencyDesk mark is a button that folds, with Home, the App Store and More room under it; no right edge rail on a desktop.

**2026-12-10**, Home on the desk: a desktop lands on Home after sign-in, and Compliance shows itself for five seconds on the first landing of the day.

**2026-12-10**, Home on the desk: the morning intro, and a bell for what is routine with a tray to put things off.

**2026-12-10**, Home on the desk: one card for each record that needs someone, Skip for today, and a footer to undo.

**2026-12-10**, desk tools: Search finds apps, actions, customers and deals from one box.

**2026-12-10**, desk tools: the grip moves the bar to any edge of the desk.

**2026-12-10**, switching and handing over: your own PIN first, then the list of people, then theirs.

**2026-12-10**, Home on the desk: the greeting and one card for each open item the desk already counts.

**2026-12-10**, top bar: on a desktop it keeps alerts, the clock and the account; the tools moved to the tools bar and the session menu.

**2026-12-10**, Settings, My account: where the session is signed in, and a warning before changing location signs you out.

**2026-12-10**, top bar: the logo slot, the station line and the edge fades follow the design file.

**2026-12-10**, desk tools: the floating bar at the bottom of the desktop, first part.

**2026-12-10**, lock desk: frosted lock screen, the PIN is checked by the server, the lock survives a reload, and Switch person is no longer a way round it.

**2026-12-08**, desktop windows: open large, always in reach, resize from every edge and corner, tiles follow the browser.

**2026-11-15**, sandbox identity checks reach Persona's API. A teller starts a check on a client. The webhook is verified. The client file shows the stored status. `npm run persona -- register-webhook` registers the staging webhook and prints the signing secret once.

**2026-11-15**, the sign-up secrets tests wait for each screen to place its cursor before they type. The earlier failures were the test typing into the wrong field, not a saved secret.

**2026-11-14**, Early Access v2.1 in Safari (the ticket's faces) and sound that never runs ahead.

**2026-11-14**, Early Access v2.1 behind every way in; the staging journey keeps its start and always has a way back to sign-in.

**2026-11-14**, staging: Start a fresh shop begins at the Early Access v2.1 page.

**2026-11-14**, Early Access v2.1: the SAM call, consent kept as evidence, calling hours.

**2026-11-14**, Early Access v2.1: the page at /early-access, wired to the server.

**2026-11-13**, Early Access v2.1: accepted at once with the ID in A2, and the two waitlist letters.

**2026-11-13**, Early Access v2.1 on the server: the ID, the waitlist, MSB number, place and invite.

**2026-11-13**, Early Access v2.1 address check: GET /api/workspaces/:slug, one reserved-word list.

**2026-11-13**, shop-ready review from `cab672f`: first ignored-PIN feedback
implemented locally; 17 core/customer-journey seams and 7 PIN/settings seams
pass on disposable Postgres. Default server failures and the Canadian
valuation gap are recorded above; this is not a deployment sign-off.

**2026-11-06**, the Vault flags Low stock only below a floor the owner set (CD-133).

**2026-11-06**, Rates v2.5: a flag for every currency the market feeds offer.
**2026-11-06**, Rates v2.5 against the engineering standard: exact margins, the server's cash figures, errors that say what failed.

**2026-11-06**, Rates v2.5 guardrails on the server: a deal under its margin floor does not post without a reason.

**2026-11-06**, Rates v2.5 Take it further (custom domain request to the team, embed code, sales), and only CurrencyDesk may frame our pages except a shop's rate page.

**2026-11-05**, Rates v2.5 gaps to the design: finger drag, the currency panel, You paid and You keep, Lock rates on the server, pricing settings by role, Pricing & rates with commission tiers, Guardrails with a floor per currency, Cost & stock with Record cash bought, the Vault's delivery cost.

**2026-11-05**, test isolation and the sign-in lock clock. The Postgres test files share one database, and some left the demo desk changed: branches on Jerusalem time, extra tills with sessions still pointing at them, the demo branch itself on Jerusalem time, a 1,000 ID line, two PINs, J. Masri as a platform owner, and a second till's balance generation. Each of those files now puts the demo desk back before it ends. `report-filings` and `str-role` state a fileable FINTRAC number instead of relying on whichever file seeded the desk first. `till-close-stale`, `earnings-visibility`, `eu-amlr` and `migrations.postgres` failed alone on a fresh database; each now makes the tables and rows it needs. The Philippines missing-rate case now clears every market snapshot inside its own rolled-back transaction, not just its own, since other files leave fresh ones. A Canada pack case stamped its earlier receipt at `now()`, which could fall a fraction of a millisecond past the window's end, so that receipt is now a minute old. In the product, a lock shown to an unknown staff id now reads the desk's first (oldest) branch's clock. It used to read whichever branch Postgres returned first.

**2026-11-05**, Rates v2.5 fixes from a review of the whole stack: home currency, pins, public cache, hours, midnight, saves, accented addresses.

**2026-11-05**, Rates v2.5 the owner's tour shows the rate page, the page shows the service fee, Texts can add the page's link.

**2026-11-05**, Rates v2.5 a window screen says it is on (migration 066).

**2026-11-05**, Rates v2.5 Auto-publish in the shop's own currency, with pinned rates left alone (migration 065).

**2026-11-05**, Rates v2.5 one set of opening hours and contact details for Settings, the rate page and the storefront.

**2026-11-04**, Rates v2.5 the shop's logo (checked PNG only) and every screen kind, layout and option the design has (migration 064).

**2026-11-04**, Rates v2.5 Website & window tab in the design's look: tiles with live previews, the rate page editor and the window screens page.

**2026-11-04**, Rates v2.5 a private rate page for every shop, the editor's server side (migration 063), preview and screen link reset.

**2026-11-04**, Rates v2.5 public rate page and window screen in the design's own look; public answers carry the shop's time zone.

**2026-11-04**, Rates v2.5 Board in the design's own look, with flags and currency names for every currency.

**2026-11-04**, Rates v2.5 Website & window tab: the owner opens the rate page and staff manage window screens from the desk.

**2026-11-04**, Rates v2.5 public pages: `/r/<address>` rate page and `/s/<token>` window screen, reading the published board only.

**2026-11-04**, Rates v2.5 server part one: per-shop public rate page (private until live) and window screens by token, both reading the latest published board only.
**2026-11-04**, Rates v2.5 desk part one: the Rates app (Board, Pricing & rates) replaces the framed York FX Rate Board in the dock.

**2026-11-03**, staging PIN reset. Staging test shops get the stored PIN 0000 behind three gates (db_environment marker, staging runtime, test shop) and a never-reset list. #609 PR B.

**2026-11-03**, PIN rules. A new or changed PIN of one digit repeated (0000 to 9999) is refused on every runtime with "Pick a PIN that isn't one digit repeated, like 1111."; runs and years keep "That PIN is too easy to guess."; 1100 and 0001 are fine. Set PIN and Change PIN show the server's reason. The browser never compares a PIN: a person with no PIN on the server is told to set one in My account, and 0000 is never accepted in the browser. The #609 staging 0000 path was removed before merge.

**2026-11-02**, staging bar. The bar takes its own space above the header on desktop, phone and the sign-in screen, and an X hides it for ten minutes. Staging detection is unchanged.

**2026-10-29**, sign-up secrets. `cdos_onb_v2` holds no password, verify code, card field or backup card, is cleaned on load, and is removed after launch. The server strips `code` and every `card*` field. Four browser tests in `tests/e2e/onboarding-secrets.spec.ts` fail on the old page and pass here. Issue #431.

**2026-10-26**, public health is shallow. `GET /api/health` returns `{ ok: true, service: "currencydesk-server" }`, does not query the database, and stays 200 while the process is up. Render still probes that path. `GET /api/health/deep` does the tenant read and returns `commit` and `lastMigration`. It is 503 `{ ok: false, error: "database" }` when that read fails. The Postgres migration read still sets `statement_timeout` to 1000 ms. Staging opens the deep check with no session when the shared staging door is open. Live requires `team:manage`. A 401 or 403 has no commit or migration fields. The result is cached for 30 seconds. `runMigrations` still logs `opening database` and one `migration applied: <id>` line per migration it applies. No migration was added.

**2026-10-24**, per-shop identity verification settings. Migration 050 adds `idv_shop_config`. The provider column defaults to `persona`. The owner reads and writes `/api/settings/idv`. The shop comes from the session. The API key field accepts only `PERSONA_API_KEY` or `PERSONA_API_KEY_<SHOP>`. A field left out of PUT stays as stored. A wrong type or an unknown field is 400 and does not change the row. Checks default to off. 049 is the inquiry map. 050 follows it.

**2026-10-24**, sandbox identity start. `POST /api/idv/start-check` is the caller's shop only. Checks stay off until `idv_shop_config` says otherwise. The route calls the registry provider. An empty key name uses `PERSONA_API_KEY`. A missing template or env value answers not connected. A per-shop advisory lock keeps the in-progress cap under parallel starts. Migration 051 adds inquiry status. This route does not reserve a credit. The credit ledger is migration 052 and is not connected to this route. This stacks on #267. 049 is on main. 050 is the shop config.

**2026-10-20**, saved till variance. A count leaves `ledger_till_balances.available_amount` as the ledger stored it. The variance on a new `ledger_till_counts` row is the counted amount minus `roundTo` of that expected. `roundTo` is the one rounding rule: half up, by the currency's minor units, the same function the ledger and receipts use. 489,176 against a stored 489,175.85 yen saves 0. 489,177 saves 1. 489,175 saves -1. Half a minor unit rounds up, so 100.50 yen counts as 101. The gap between the stored figure and `roundTo` of it is always less than one minor unit. A two-decimal currency is unchanged, so 100.00 CAD against 99.85 saves 0.15. KWD stays at three places in `roundTo`, and a KWD count is still refused because the ledger stores two places. A new count row gains `stored_expected_amount`, the unrounded expected next to that variance, and the till session exports it with the count. Older rows keep that column NULL. Nothing backfills them, nothing writes 0, and their saved variance is not recalculated. On the end-of-day sign-off, a row saved before the column shows the expected exactly as it was saved in the drawer column, in the same ink as the other drawer figures. The variance column shows only the saved difference. 100 against 99.85 yen reads 99.85 in the drawer and +0.15 in the variance, and Counted stays 100. That +0.15 is the same variance as the CSV and the database. A close and a handover save the same signs as an interim count: 489,177 is +1 and 489,175 is -1. The grey line says: Counted before whole-yen display. Variance shown as saved then. The total uses that saved variance and names its currency, so +0.15 JPY does not read as 0.15 CAD, and it does not read balanced. A row that stored its expected still shows the whole-unit difference. The count row is append-only, so the field cannot be updated. A close and a handover save the same rounded variance as a count. This is not the true-up. The drawer balance keeps the fraction.

**2026-10-20**, cross deal words. Neither side home reads "We bought INR, sold USD" on the receipt and "Bought INR, sold USD" on the deal row and the ledger Priced row. The reverse pair names USD first. A home pair still reads "We bought USD" or "We sold USD".

**2026-10-20**, INR sold for USD. The desk direction follows the currencies and the home currency. A CAD desk selling INR for USD sends `customer_cross`. A pair with the home currency paid out still sends `customer_sell_foreign`. A pair with the home currency paid in still sends `customer_buy_foreign`. The server check is the same rule it already enforced.

**2026-10-20**, small rates and the board field. A rate below 0.001 keeps four significant digits, so 1,000,000.00 to 725.40 shows `0.0007254`, and 1,000,000.00 to 98.50 shows `0.0000985` rather than `0.0001`. The sheet, the receipt, the deal detail, and the customer quote use that figure. The note follows only when it was rounded. pinNote clears 4.5:1 on the sheet, and the receipt is a paper island so that light token stays on white paper. The ticket uses noteOnInk, which clears 4.5:1 on the ink. The Board rate field and Override keep the computed figure: `0.00098` stays `0.00098`. An unmapped quote error is the plain sentence, not the server text. Amount minor units still follow the two-place amount line until #233.

**2026-10-19**, rate on the sheet. Head of Design settled the rule. The payout is the figure of record. The sheet, the summary, the receipt, and the booked deal show the rate that payout came from. It always shows at least four places. It shows five or six only when that rate times the amount equals the payout with nothing left over. Otherwise it shows four places and the note "Rate rounded. The amounts are exact." The note is small and grey under the rate on the sheet, one line on the receipt, and it appears only when the rate was rounded. The board rate is not the figure next to a payout. The editable field is labeled Board rate and keeps its precision. A quote the board cannot price, a direction that does not match the currencies, and a negative spread are cashier sentences. The raw words `negative spread` and `direction and currencies disagree` do not reach the screen. 100.00 to 10825 at zero places is `108.2500` with no note. On the desk, 1,234.5 INR stays one decimal, and 100 INR to 1.18 USD shows `1 INR = 0.0118 USD` at four places. 3,000.00 CAD to 2,166.31 USD shows `1 CAD = 0.7221 USD` and the note.

**2026-10-20**, yen and won on the screen. The screen reads places from the server `scales` table once the desk has loaded it. Before that load, and if it fails, the screen uses the ISO minor units, so `fmt(200, 'CAD')` is `$200.00` and yen is already whole units. A code the table does not name is 2 places. Three-decimal scales are shown at three, so 1.235 dinars reads 1.235. The ledger still stores two and still refuses to book a three-place currency. `storedText` keeps extra stored digits. `unitText` does not: a new payout, and the till's expected figure, show 99.85 yen as 100. The cash variance is counted minus that whole-unit expected, so 489,176 against a stored 489,175.85 yen reads balanced, and 489,177 reads +1 over. 100 against 99.5 yen is balanced, because both whole-unit figures are 100. When the stored expected is off the grid, one grey line under Expected names the stored figure, and the counted home amount sits on that Expected line. The same line is on the count. On the reconcile and on the end-of-day sign-off the line is a full-width row under the currency. Below 600px the reconcile table is replaced by the phone close: Close the till, a Count, Check, Close bar, one grouped row per currency, and a Close the day dock pinned above the tab bar. An uncounted row has a Count button. A counted row says You counted, the figure, Expected, and a chip (Matches, or the unit over or short). The unit word is the last word of the currency name. Yen, won, yuan, baht and rand stay unpluralised. Danish and Norwegian krone pluralise as kroner, Swedish krona as kronor, and Brazilian real as reais. Kuwaiti dinar reads dinar. Until every currency is counted the total stays a hint, Count every currency to see your total, and the dock is disabled. Once they are, the total shows Expected, Counted and Difference. The phone colours are the mockup colours, including #5E5E63, and not the app mute grey. From 600px up the table stays. Its close reads Close day and lock book, and the expected total keeps two CAD places, so this drawer reads 5,451.60. The counted total adds the home amounts and rounds once, so a yen-only count reads 4,451.11. An empty last count reads Never. The dock background runs down to the tab bar, and 12px of that white sits under the caption. The wide heading reads Reconcile and close, day 1. The heading stays clear of the operator strip. On a phone the sign-off line wraps inside the visible card, and the stored figure stays one unbroken number. That line is pinNote, which clears 4.5:1 on the white panel. 1,000.50 CAD has no line. The book still stores the fraction. This is the screen half of the minor-unit split. It edits `cdos-till.jsx` and `cdos-reports.jsx`.

**2026-10-19**, yen and won. A new payout is rounded half up to the currency's own minor units, from the table already in `server/src/ledger/currencies.ts` (`roundTo`). JPY and KRW are whole units on the quote, the booking, and the receipt. `10000.55` JPY is refused with a sentence that says yen has no minor unit. A stored `10781.00` still posts, because the money columns read back two places. A closed day shows stored units as stored, so `200.80` yen stays `200.80`. An open day rounds each row and then adds, so `100.40` and `100.40` total `200.00`. The till expected figure is the stored balance. A count of `100` against `99.85` yen used to save a variance of `0.15`. The saved variance now follows `roundTo`, in the 2026-10-20 saved till variance note. KWD and BHD keep three places in `roundTo`. The ledger still does not store a three-decimal currency on an exchange. A remittance face amount in JOD, KWD, BHD, OMR, IQD, TND, or LYD still posts at two decimal places, and a third decimal is refused. This removes the fake yen variance from draft #137. It does not fix the rest of that draft: counts that change what the cashier typed, the raw 500 on a bad count, the fake 1-to-1 CAD value, or the KWD wording. The figures that screen draws from this book change: an open day's units sold goes from 200.80 to 200.00, and that same total is what the report CSV and the vault list show. The summary returns cash drawer movement on the same open-day rule: two open-day payouts of 100.40 yen are Paid out 200, and two open-day receipts of 100.40 yen are Received 200. Net position is -200 when only the payouts are in the window. The period summary CSV does not export that table. A yen remittance receipt no longer ends in .00. The Transfers detail and its printed receipt show the ledger receipt lines, grouped with the desk's own number format, so a whole yen payout reads 10,825 JPY rather than 10825 or 10825.00 JPY. Customer pays on that detail and on the printed receipt reads 100.00 CAD. The printed rate reads 108.25 JPY/CAD. The Ledger receipt label uses pinNote, which clears 4.5:1. The status timeline uses the desk clock, so a 12-hour desk reads 09:00 as 9:00 am. The cash drawer table draws the summary's movement cell by cell, so an open day of two 100.40 yen payouts reads 0 in, 200 out, and Net -200 rather than 200.8. A CAD row on the same table keeps two decimals, so that day reads 200.00 in, 0.00 out, and +200.00 net. The headers are In, Out, and Net, and one caption in pinNote says what they are. That caption clears 4.5:1.

**2026-10-19**, test isolation. The document-reads suite's last case leaves York FX on the British pack, and the report-filings suite's last case does the same. Each file puts the seed pack back (`CAD`, `pack-ca-v1`) before it ends, then reads the York FX desk and requires CAD and `pack-ca-v1`. No cheque source changes.

**2026-10-19**, menubar clock. The header uses the Audit Trail clock, in `settings.timezone`. A 12-hour desk reads 16:05 as 4:05 pm. A 24-hour desk still reads 16:05. The 12-hour box is the width of `12:45 pm`. The 24-hour box is the width of `23:59`. A stored zone the clock cannot read falls back to the browser zone, then UTC, and the menubar still shows a time.

**2026-10-19**, a few em dashes. Branch Network says "Drag someone onto a branch to assign them, or onto a till to post them to that drawer." The employee password line is unchanged from the period form. The offline line and the empty-name line use a period. The Visit title uses a vertical bar, the description says "Unit 102, footsteps", and the lede keeps one sentence through "directly across". Getting here says Bloor-Yonge. The quote text and the confirm text drop the em dash in their own commit. The confirm clock and the period after a.m. are unchanged. Each file's count must match its baseline exactly. Settings is 101, including 18 dashes in the business-profile copy that are not reworded here. web/app/os.js is 779.

**2026-10-19**, plan changes in the Stripe portal. The plan on a subscription is read from its price; the `currencydesk_plan` label stamped at checkout is only a fallback, because it is stale after a portal upgrade or downgrade. A paid invoice sets the shop's plan from the price it charged for (the positive line), so it no longer depends on `customer.subscription.updated` arriving first. A subscription update that is `active` (or `trialing`) with no `pending_update` also sets the shop's plan: the portal does not move the price until an upgrade is paid.

**2026-10-19**, subscriptions in US dollars. Every plan is billed in USD: Rates US$299, Full System US$599 and AI Bundle US$749 a month, with annual at 10% off, all tax-exclusive. `render.yaml` names the six live USD price IDs. The Billing & plan screen and its invoice show USD, and the site FAQ says US$. The live Stripe key and webhook secret are set in Render.

**2026-10-19**, PIN switches. A manager sees On or Off in the ink colour for switch, till, void, and a person's Require PIN. The note is "Only the owner can change this." The owner still has the switches.

**2026-10-19**, Require PIN. A non-owner who changes Require PIN, a PIN switch, a PIN hash, or pinMustChange gets 403. The audit `settings.pin_owner_refused` names the session, not a client actingUser. The owner is the signed-in role administrator. A compliance officer who holds compliance:thresholds is still refused. Granting that permission is the owner's. Switch still asks for a PIN when the flag is off.

**2026-10-19**, employee rank. A role or permissions change, a removed row, a known person put back, and the first copy of an empty list are the same edit. The actor has to rank strictly above that person, using `ROLE_RANK`. The owner is the signed-in role administrator and is not locked out. The audit is `settings.pin_rule_refused` and names the session. A PIN-only row is not this edit.

**2026-10-19**, Settings → Accepted IDs. The owner switches catalogue ID types on and off per shop; NULL follows the pack, and every type the catalogue accepts is on by default in every pack. Packs lock types in code (`server/src/ledger/id-type-rules.ts`); the health card is locked everywhere, with Canada's FINTRAC and Ontario note. The route is every role's to read and the owner's to change; a locked type and a list with no photo ID are 422, and a change is an audit row with no document number. A switched-off type is refused on add and on change (`ID_TYPE_NOT_ACCEPTED_HERE`); one already on file reads in full with its status and a quiet notice. The pickers follow the list. Migration 047. 041 is still claimed by open draft #132, 042 by #130, and 043 by #138.

**2026-10-19**, ID-type catalogue and health cards. One list, `shared/id-document-types.js`, loaded by the server and by the desk. A type outside it is 422 `ID_TYPE_NOT_IN_CATALOGUE`. A health card is 422 `HEALTH_CARD_NOT_ID`, "Health cards can't be used as ID. Record a current photo ID." The BC Services Card is accepted. A health number is not in any client read, search, report, register, CSV, LCTR or STR field, or the saved desk document. It does not identify a file. Stored rows are not rewritten and stored numbers are not blanked. No migration.

**2026-10-18**, names and comments. Every tracked file name was checked against CONTRIBUTING, and every comment and doc line against the code. Statements the code contradicts were corrected; nothing that could not be shown wrong was changed. `server/src/state/defaultChequeSchedule.ts` is `default-cheque-schedule.ts`. `tenantState.ts` and `settingsWrite.ts` keep their names until the open pull requests that edit or import them have landed. The desk no longer carries an uncalled function that made up an address and an ID number from a name. The Cross-Border EFT report no longer says transfers do not post; it says the page is built from the Transfers app's own records. The owner ended the PR freeze.

**2026-10-19**, till PIN in the desk snapshot. A pin field on an employee in `PUT /api/tenant/state`, and a pin key on the document itself, is stripped from the object form and from the JSON string the desk saves and never stored on the staff record. `GET /api/tenant/state` returns a copy with those keys removed and does not write. Cleaning PINs already stored is a separate change. 0000 is the old no-PIN default, so it is stripped and not counted, and it does not write an audit row. The response includes `pinsIgnored`, capped at 40. The audit row `settings.staff_pin_ignored` names staff ids on this desk after duplicates are removed, then caps that list at 40. A teller naming another `staffId` on `POST /api/staff/pin` is 403 with no write. A manager cannot set an administrator's PIN, another manager's PIN, or a PIN on another desk. An administrator may set someone else's PIN, must-change, with a `pin.set` row. A weak PIN on that path is 422. Follow-up: client shows Set your till PIN in Settings when pinsIgnored > 0.

**2026-10-18**, issuing a till PIN. Issue a new PIN on an employee profile sends `{}`, and the server issues one. An empty JSON body is still refused. The JSON parser is unchanged. The button is hidden whenever the server would refuse, including someone of the same rank below owner, and for the signed-in person. The screen ranks a compliance officer with the server, at 2. A failure on the screen is one of a fixed set of sentences. The screen never repeats the server's words. Anything else, including Bad Request, is "The PIN was not issued. Try again." No connection is "No connection. The PIN was not issued." Remove a team member and delete a desk send no content type when they have no body. The PIN is shown once and must be changed on first use. A manager can issue one for someone they manage. A teller cannot. My account says a manager issues the first PIN and the person changes it the first time they use it. The password line says: Only you know it. Changing it signs out your other devices. It does not say everyone starts at 0000. The server still refuses 0000. Issuing above your role says "You can only issue a PIN for someone below your role." The PIN line is the same in both places: take a till, switch accounts, and void a deal. On a phone the title sits above the PIN. The owner asked for this fix during the freeze.

**2026-10-18**, usernames and the work email. A new username is the first name and the shop handle, picked by the server and free on every desk. A taken one is 409 with the next free one; a CurrencyDesk-ID shape is 400. Creating a sign-in emails a temporary password to the work email with the username and the link, or shows it once when there is no address. Sign-in that names no desk finds a username on any desk when exactly one desk holds it; one that names a desk stays there. Migration 046. 041 is claimed by open draft #132, 042 by #130, and 043 by #138.

**2026-10-17**, cheque fees. The owner and a manager can change the cheque fee schedule, including to 0%. A teller, a senior teller, a trainee, and an auditor cannot. Who may write it is `canWriteSetting`. Today's default allows a branch manager and a compliance officer, and the owner is always allowed. That table is not stored and has no screen. A stale numeric version is 409 before the fee refusal. A platform row does not remove the save. A teller's document cannot replace the fee key. A refusal is 403, the stored schedule is unchanged, and the audit action is `settings.cheque_fee_refused`. A save that lands writes `settings.cheque_fee_changed` with who, when, and the old and new price of each type. Every cashing is priced from the saved schedule, or from the default schedule when none is saved. A type that schedule does not name is 422 CHEQUE_TYPE_UNPRICED and nothing is written. The fee in the request is not the price. A saved 0% still books 0.00. The Fee schedule tab is read-only for a teller and for a cashier, with no inputs before any Save, the sentence wraps, and the phone table uses the same card, padding, Fee % column, and sideways scroll as main. Min fee shows two decimals, the example is the body colour, and its header is $2,000.00. A grouped list for the phone follows in its own change. The header names the person signed in now. A second save against a newer version keeps the typed values until Reload, which loads the server schedule and its version. The conflict line stays on screen, its text is darker than the amber token, Reload and the Risk select are 44px, and a save with no version that would change the fee is 409 with no write and no refusal row. The screen and the server price a cheque fee with the same integer-cent half-up helper. Payroll at 2% of 1,000.25 is 20.01. A float multiply prints 20.00. A face of 1,000.5 is the same 20.01. Fee %, a minimum, and a maximum accept at most 2 decimal places on save. More than that is a 400 that names the field, and the schedule is unchanged. A fee % says "That change didn't save. A fee % can have up to 2 decimals, like 2.25." The check reads the number, so 1e-7 is refused and 1e2 is 100. The Fee % field is text. Clearing it and leaving the field restores the saved percent. The table and the edit state show a stored 2.125 as 2.13, the figure booking uses, so saving another row stores 2.13 for that percent. A percent already stored with more places rounds half up to 2 when the fee is read, and the cheque still books. The cheque route books a face of 1000.5 at 2% as 20.01. A figure the helper cannot read is refused on save and at booking, by the same reader, so a schedule that saves can still be priced. An unreadable figure is not booked as 0.00. Min fee "4." tidies to 4.00, and Fee % "." restores the saved percent. The teller sees "Nothing was cashed. The fee for this cheque type can't be read. The owner or a manager can fix it in Cheques, Fee schedule." The places banner is 13px, outlines the field that broke the rule, and sets aria-invalid. The phone table's sideways scroll stays until the grouped-list change.

**2026-10-12**, shop sign-in. A wrong password at `/login` is counted in
Postgres, five per account and twenty per address, for fifteen
minutes. The count is written before the answer, so a burst cannot
slip a correct password through after the limit. The lock says "Too many tries. Try again in N minutes." The screen says "Too many tries. Try again at 10:42 AM." The hour is the shop's own clock, so the zone is not repeated. While that holds, the button reads Sign in, with a lock, and it is disabled. It comes back when that time passes. With no time from the server it says "Too many tries. Try again in a few minutes." and Try again sends the password once more. Asking for another code while locked says "Too many tries. Try again at 10:42 AM." A staff id with no @ does not see the email-code line. not you?, SHOW, and the reset link are 44px. Forgot it? and the OS mark use the body grey (#6E675E), so each clears 4.5:1. A staff id with no @ is password-only: the button reads Sign in on that step and again after the lock ends. The greeting uses the display name, as in Welcome back, M. Costa. The lock hour is the shop clock in America/Toronto, including when the process zone is Asia/Jerusalem. An unknown staff id gets that same sentence. A valid `CF-Connecting-IP`, including IPv6, is the client when the
socket is a published Cloudflare address, or when the socket is a
private address and the rightmost `X-Forwarded-For` hop is Cloudflare.
IPv6 /64 rotation is accepted for now and is a follow-up. A missing
or invalid header counts the socket and warns without the header
value. Otherwise a private socket counts the rightmost hop, and
anything else counts the socket. The first request logs the header
names present, with no values and no IPs. Render's docs say the app
sees the proxy IP and that the first `X-Forwarded-For` entry is the
client. This count does not use that first entry. A caller-supplied
header cannot open a new bucket unless the hop is Cloudflare.
Production mail uses `is not set` for one missing name and `are not
set` for both, and a provider error body that cannot be read still
logs the status. An owner or a
manager can clear the account
counter, and `RESET_STAFF_PASSWORD` clears it too. The emailed-code
step gives one answer, in the same time, for an unknown id and a
wrong code, and it checks a code only after the password step has
left a server-side marker. A wrong code says "That code isn't right.
Check your email." Production without `RESEND_API_KEY` or
`EMAIL_FROM` does not send and does not log the code. Migration 044. 041 is claimed by open drafts
#96, #110, #120, and #132, 042 by #130, and 043 by #138.

**2026-10-18**, cheque schedule on every desk. Migration 045 writes the default schedule where none is stored. A stored null, an empty string, `[]`, or a value that is not a non-empty JSON array is missing, and the default is written. A schedule already stored, including 0%, is left byte for byte. One audit row per desk that changes, actor `system migration`, with the value before and the value after. A second run writes none. A desk created afterwards, including signup, onboarding, an admin, the platform tenant, and the York FX seed, is given that default at creation.

**2026-10-18**, cheque fee rounding. The screen and the server share one integer-cent helper. Payroll at 2% of 1,000.25 books 20.01, and a face of 1,000.5 is the same 20.01. Fee %, a minimum, and a maximum accept at most 2 decimal places on save. More than that is a 400 that names the field, and the schedule is unchanged. A fee % says "That change didn't save. A fee % can have up to 2 decimals, like 2.25." The check reads the number, so 1e-7 is refused and 1e2 is 100. The Fee % field is text. Clearing it and leaving the field restores the saved percent. The table and the edit state show a stored 2.125 as 2.13, the figure booking uses, so saving another row stores 2.13 for that percent. A percent already stored with more places rounds half up to 2 when the fee is read, and the cheque still books. The cheque route books a face of 1000.5 at 2% as 20.01. A figure the helper cannot read is refused on save and at booking, by the same reader, so a schedule that saves can still be priced. An unreadable figure is not booked as 0.00. Min fee "4." tidies to 4.00, and Fee % "." restores the saved percent. The teller sees "Nothing was cashed. The fee for this cheque type can't be read. The owner or a manager can fix it in Cheques, Fee schedule." The places banner is 13px, outlines the field that broke the rule, and sets aria-invalid. The phone table's sideways scroll stays until the grouped-list change.

**2026-10-12**, serialization retry. A post that Postgres aborts with 40001 is run
again, up to six times. The aborted attempt wrote nothing. The same
idempotency key makes the next attempt the same post. A quote the other
attempt has already posted is that stored post, not a refusal that the
quote is no longer active. A key already saved with no stored answer
posts once. It is not refused as IDEMPOTENCY_IN_PROGRESS. The teller
sentence for that code is "This request is already being posted.
Nothing else was posted."

**2026-10-12**, platform write gates. An auditor on the platform team can
read desks, applications, billing, people, and the audit trail. They
cannot suspend or delete a desk, create one, change a plan, reset a
password or a PIN, issue a CD-ID, block a person, invite a desk, or
edit an application. Suspending and deleting a desk require
`security:manage`. Changing a plan requires `billing:write`. A body
that does both has to hold both, and nothing is written until both
checks pass. Creating a desk by hand requires `desks:write`. Acting
on a person requires `people:write`. An invitation and an application
edit (notes, status, answered, labels, rotating the code) require
`applications:write`. Support does not suspend a desk and does not
change a plan. That loss of suspend and delete is the rule. The need
is read from the fields on `PATCH /api/admin/tenants/:id` and checked
before the body is validated, so a caller who does not hold it gets
403 even when the body is bad. A read still answers any platform role.

**2026-10-12**, cheque reversal door. `POST /api/ledger/transactions/:transactionId/reversal`
refuses `cheque_cashing`, `cheque_clearing`, and `cheque_return` with
`REVERSAL_NOT_ALLOWED`. The message names
`POST /api/ledger/cheques/:chequeId/reversal`. A generic reversal of a
cashing used to put the cash back, leave `ledger_cheques.status` as
held, write no cheque event, and then refuse the cheque route forever
with `REVERSAL_ALREADY_EXISTS`. A clearance and a return were the same
hole on their own transaction rows. The cheque route itself is unchanged.

**2026-10-12**, PIN guesses. A wrong PIN, and a wrong sign-in password on the
forgot-PIN door, is counted before the slow check. That guess is given
back as soon as the current PIN or password checks out, so a later
refusal does not count. Only a wrong current PIN, or a wrong password
on that door, counts. A right PIN on the keypad gives the run back.
A burst of wrong guesses still stops at five. The lock still lives in
memory on this process.

**2026-10-12**, staff switch. Taking the desk from the avatar menu is a new
session. `POST /api/auth/switch` checks the next person's server-held
PIN. A missing PIN, a manager-issued PIN they have not replaced, the
guess `0000`, and a locked keypad are said inside the PIN dialog. The
name is an initial and a surname, and the space between them does not
break. `0000` and the other easy PINs are refused when someone sets a
PIN, not only when they switch. `0000` on a switch does not count as a
wrong try. Five wrong tries lock the keypad, and the lock clears on
its own in 5 minutes. The dialog's Cancel key uses the desk font at
15px. The route revokes the cookie that was live and issues one for
them. Two switches from the same cookie cannot both win. The till
session belongs to whoever counted it. A switch does not hand it over.
A teller or a supervisor keeps that workspace only when they counted
it, or when nobody has. A manager, an auditor, or compliance can stay
on it to look or to approve, and they do not become the person who
counted it. Anyone else is asked to pick a till. A deal, and cash in
or out, on a till somebody else counted is refused until the new
person does a handover count. A manager may approve. They may not
move the cash. A mid-day count is only for the person who holds the
till, and a count reply to anyone else carries no expected amount.
The handover is a blind count. It closes the old session, writes the
variance on that session, and records the person who counted as the
closer and the counter. It opens a session they counted. The screen applies the role
`/api/auth/me` returns after the switch. The Settings toggle that used
to skip the PIN does not skip the server. A deal, a till open, and an
audit row carry the new session. The first-run tour is once per person,
on sign-in. A switch or a handover does not open it and does not mark
it done. Before this, a successful switch wrote nothing, so a deal
whose screen said one person and whose `actor_id` is another cannot
be found with a query.

**2026-10-12**, teller earnings. A teller can post a deal and still cannot
read what the desk earned. The customer-facing fee stays, because the
customer was charged it. `GET /api/ledger/summary` keeps `feesHome`
and leaves off `earningsHome`, `realizedPnlHome`, `costOfSaleHome`,
the same money on each teller (`feesHome`, `earningsHome`,
`realizedPnlHome`), and `realizedPnlHome` on each currency. The
transaction list keeps `feeCad` and leaves off `spreadCad`,
`costOfSaleHome`, `realizedPnlHome`, and `marketMid`. A reprinted
receipt still prints the fee line. Position leaves off
`unrealizedPnlHome`, `costBasisHome`, `marketValueHome`, the market
unit, and the average cost, and it keeps the quantity. The cheque
register keeps `feeAmount`. A quote that is still being priced keeps
its fee and its spread. Once that quote is posted, cancelled, or
expired, the read and the post and cancel acknowledgements leave off
the spread and the mid. The ledger does not offer a teller the
earnings sheet, the view-earnings link, or empty spread, revenue, and
margin cards. Closing the day (`till:close`) is what opens those
reads. A teller cannot close the day. An owner, a supervisor, and a branch manager close
the day and still see the figures. An auditor and a compliance
officer do not close the day, and they do not hold
`report:earnings`, which is the same as on main. That permission
exists and nobody holds it. Granting it is a later decision.

**2026-10-17**, owner-only settings. Non-owners may change only the
allowlist their screens write. A manager may also change the default
spread. A teller who sends a different default spread is refused,
audited, and the stored spread is kept. A different owner-only value,
including the large-cash line, is refused whole and audited. Leaving a
derived key out (role presets, billing plan) keeps the stored value
and saves the rest. A refusal of any other save reloads the stored
  desk and saving continues. The settings rail follows the signed-in
  role. Rates & fees locks every price except the default spread, which
  a manager or the owner can change. A teller gets no Save on that
  panel. A manager's line says they can change the default spread. A
  teller's line says to ask the owner or a manager. A locked amount
  shows two decimals. A refused Rates & fees save keeps the typed
  values and repeats that person's line above Save, with no toast and
  no error code. A manager cannot move the large-cash line. The ledger
  threshold route was already the owner's.

**2026-10-11**, phone bottom bar. At 430px and under, the header is the
shop name, a till dot that reads Till open or Till closed, and the
profile button. Five tabs sit on a fixed bar: Rates, Ledger, Clients,
Till, More. More is the other apps that role can open. There is no
floating +. New transaction stays on the ledger, and that sheet
covers the bar. The window title
bar is hidden; the app fills that space and scrolls under the
56px header and the 64px bar. The active window is solid, and a
window that is not active is not shown. In-app tabs stay. A ledger record
has its own Back, because that was the one action that lived only
in the title bar. The bar includes the iPhone safe area.
The Cash Drawer header stacks down the screen instead of collapsing
the title into a narrow column. A ledger reference
and a client name stay on one line. A wide table scrolls inside its
card instead of breaking each column into single words. An unselected
tab is #6B6760, 12px on a 16px line, weight 500. The selected tab is
that app's colour at weight 700, with a 32px marker along the top of
the tab, and so is the open in-app folder tab. The window-title dot stays off the phone
header. A phone shows no desktop window chrome: no traffic lights,
title bar, top icon menu, logo or store row, dashed Your logo box, or
resize grip. With no shop logo set, the phone header is the shop name.
The till line keeps its open or closed mark: an 8px #157A3E dot
with a 2px white ring while the session is open. On the cash
drawer the whole column scrolls, and the count panel is a solid
sticky panel pinned to the bar. More uses the colour of the app it opened, or the ink when
More itself is showing. Wider than 430px, the desk is unchanged. Rate rows lead the
rate board. The drawer count keeps its chips and Save count in view,
and says "Not counted" until a currency is counted. The ledger search
stays one line. Screening reads Not connected. This sits on the phone
layout that landed with the desk-fits-a-phone change.

**2026-10-19**, public site claims. The public pages say what the
desk does today. Canada is the only live country. In Canada the
desk applies the identification lines and will not post a deal
over a line until a teller records the ID. Staff check the
document in person. Outside verification is not connected. A
refused attempt is not written to the book. The desk does not
draft or send a suspicious transaction report. A desk runs under
one country's rules, chosen at setup. Adding a location does not
load a second pack. Singapore and Hong Kong have no pack. The compliance page and
the home Hong Kong card both state money changing at HK$120,000
and remittance and wire transfer at HK$8,000. The home card says
the MSO licence is not tracked and names five-year records under
AMLO Schedule 2, section 20. The home Singapore card says the
payment licence is not tracked. Each Singapore row on the compliance
page says "No Singapore pack is built." Verified
and Verified Plus are planned badges, not connected. The desk
does not read a licence. Records stay while the account is open,
and keeping them for the statutory period is the shop's
obligation. Export is the ledger CSV, a client report, and report
CSVs. There is no single export of every client file with its ID
scans. CurrencyDesk staff can reach a desk for setup, support,
security, or a legal demand. Hosting is Render in Oregon, in the
United States. The database is Neon [Neon region: to confirm].
The pages do not name a Neon region. Privacy section 8 shows
[Data processing terms with Render and Neon: to confirm]. The placeholder is followed by a period. The
desk does not delete records on a schedule while the account is
open, and keeping them for the statutory period is the shop's
obligation. The pages also name Cloudflare, Resend,
Stripe, Twilio, Google, Tavily, and ElevenLabs. A storefront quote
number is used only for that quote and its confirmation, and the
pages say the desk does not send marketing to it. Admin changes are
logged. Admin reads are not described as logged. A quote can be
texted to the number given, only for that quote, when texting is
set up. If texting is not set up, no message is sent. Sanctions
screening is not connected. The AI copilot
is marked coming soon, not included yet, with a neutral chip,
and it is not in the AI
Bundle's list of live features. FAQ 40 does not offer a full
export on request. The AI Bundle stays $749. Founder
offers and the other printed prices are unchanged. Em dashes and
en dashes are out of the visible copy, titles, and meta.

**2026-10-11**, public site claims, fourteenth pass. Only
the exact names "24-hour rule" and "24-hour aggregation rule"
are kept. A 24-hour setup fails. Spaced 48 hour and 2 hour,
two-hour, less than two hours, over-night, and replies today
fail. A comma after the SMR terrorism-financing clause does
not keep the deadline.

**2026-10-11**, public site claims, thirteenth pass. The
SMR terrorism-financing deadline is allowed only as that whole
clause, on the compliance page and the FAQ. A longer sentence
does not borrow it, and the clause fails on the homepage. A
hyphenated live-rates, a dash entity, and en, em, and hair
spaces cannot hide a timing claim. 2-hour, within the hour,
next-day, reply today, and a board that moves with the market
fail. The contact page still says a reply within one business
day, so that phrase is not banned.

**2026-10-11**, public site claims, twelfth pass. The
claims check allows a regulator clause only when that clause is
the whole clause, and only when the clause itself contains a
banned pattern. The kept clause is the Australia SMR terrorism
financing deadline. US CTR and SAR phrases are not on the list.
A tag inside a word, an unquoted meta value, a hyphen entity, a
thin space, and a fullwidth dash cannot hide a phrase. 48-hour,
less than an hour, overnight, every second, always current, and
plenty of shops fail. The publish step no longer says the board
is always current. The legal page says early access once.

**2026-10-11**, public site claims, eleventh pass. The
onboarding greeting says the desk is set up. The homepage and the
mobile page say available in Canada, early access, where they used
to say live in Canada. The Live and Not live country labels stay.

**2026-10-11**, public site claims, tenth pass. The homepage
says a rate board built from market rates, and the setup step says
mid-market rates. The legal page says the service is in early access
in Canada. Onboarding says you are ready to trade once the desk is
set up. The homepage button says See a demo. The FAQ no longer says
the software is handling live money, or that a market is going live.
The early-access question asks when you want to start. Onboarding no
longer says the public page goes live, that rates are pushed live, or
that someone calls after you go live. The claims check rejects
handling real work, see it live, and live board. Live rate board
stays the plan name.

**2026-10-11**, public site claims, ninth pass. The pricing
point says mid-market rates are refreshed regularly. The server
pulls them on `RATES_SYNC_MINUTES`, 60 minutes unless that is set
otherwise, so the page does not say hourly. The Australia cards on
the homepage and the mobile page no longer carry an SMR line.
Australia stays marked Mid 2027.

**2026-10-11**, public site claims, eighth pass. Unicode
dashes fold to an ASCII hyphen before the two readings. A
regulator deadline is kept only on the compliance page and the
FAQ, and only when it is one of the deadlines those pages cite,
each starting with the report name. A report name later in the
sentence does not keep a different deadline. The checker also
rejects 48h, Nh, N hrs, under N hours, and replying today. The
homepage description names the rate board. The site feature says
buy and sell rates are published from the desk. The onboarding
preview says Board preview (sample), with no pulsing dot. Contact
asks for a note and does not time the reply. The Rates plan keeps
the name Live rate board, and the checker allows that exact phrase.

**2026-10-11**, public site claims, seventh pass. The desktop
footer has no clock. The public rate board says it is a sample, and
its figures do not move. The onboarding landing has no clock and no
LIVE pill. Its ticker starts with a fixed "Sample rates" tag. The
FAQ does not say owners stop using their old books within a
fortnight. The claims check also rejects an N-minute compound,
same-day, a fortnight, within N hours, in N hours, 24/7, real-time,
and live rates. A regulator deadline that names SMR, STR, SAR, TTR,
CTR, or IVTS may still say within N hours.

**2026-10-11**, public site claims, sixth pass. The mobile
hero strip says "Sample rates" above the figures, in the strip
itself. The desktop hero card is titled "Sample rates", with no
green status dot and no clock. The black ticker starts with a
fixed "Sample rates" tag that does not scroll.

**2026-10-11**, public site claims, fifth pass. The mobile
hero rates are labelled Sample. They do not move, and the strip
does not show a clock or a pulsing dot. The public pages do not
give a measured time for a visit, a reply, or setting a desk up.
The claims check rejects "in seconds", "in N seconds", "in N
minutes", a minutes duration, "N seconds", "same afternoon",
"same day", "about a week", and "within a week", on both readings
of a soft hyphen or a zero-width character. Onboarding says
"Encrypted connection", and that Stripe checkout is not connected
yet. The mobile copilot card is tagged Planned.

**2026-10-11**, public site claims, fourth pass. The onboarding
line about a rate board no longer says plenty of shops run on it.
It says you can run on that alone and add a site whenever you want
one. The claims check reads each page twice, once with zero-width
characters and soft hyphens deleted and once with them turned into
spaces, and a banned phrase on either reading fails. It also rejects
"UN list", "United Nations list", and "best protection". `check:parse`
and `check:sanctions` both stay.

**2026-10-11**, public site claims, third pass. The onboarding
agreement does not say client verification is billed. The site does not
name a most-chosen or most-popular plan, and it does not give a measured
time for closing the day or for a repeat deal. Per-tier KYC prices are
off the public pages. One planned price remains: from $3.99 a check,
and nothing is charged today. The claims check also rejects dotted
acronyms, OSFI, a singular real shop, invisible splits, "screened
against", and "sanctions screening" except the sentence that it is not
connected.

**2026-10-11**, public site claims, second pass. There are no shops on
the product yet. Canada is the only live country. Serbia, India and the
Philippines are marked not live, and their rule tags no longer say they
are on the desk. The site does not say deals are running in real shops,
that a first shop exists, that anything was measured at the counter, or
that history is imported. History is entered by hand. ID verification is
not billed. That pass named only Render (hosting, United
States) and Neon (database) as service providers. Hero and feature amounts that are not a
regulatory threshold are labelled sample figures. A large cash worksheet
can be prepared from the book and is not sent. The 24-hour window on the
server starts at midnight in the branch time zone. Screening is not
connected. Texting is not connected. The site does not claim encryption
at rest, and it does not claim data is held in the region where the desk
operates. Subscription prices printed on the site are unchanged.

**2026-10-11**, New transaction on a phone, follow-up. Under 600px
an incomplete deal says "N steps left" and stays tappable. Tapping
it marks the first missing item. The checklist says "ID not
recorded yet". Text quote is hidden unless SMS is configured, and
the verify nudge is hidden while Persona is off. Rates show four
decimals. Ticket amounts include the currency code. The amount
the customer receives is the text colour in the field and white
on the ticket. The badge reads "We sell" or "We buy" in the sell
and buy colours. Exchange, Margin, Before you post, and the rate
line are sentence case in the sans face. The checklist says
"Purpose and source of funds" and "Needed for this amount", and
tapping it scrolls to those fields. That target is 44px. Before
you post, Ready, the date, and the rate line use #6B6760. The
customer stats read "ID on file" and "Last {n} days". Purpose and
source borders turn red only after an empty field is left. The
ledger-record heading is hidden. The type row keeps a 16px inset
and fades at the right edge. Record the ID is one column, and its subtitle is "Type, number and expiry".
A date reads like "Oct 11, 2026". The amount field keeps the digits
that were typed. Recording
an ID for a customer who already has a file posts the document on
that file. Wider than 600px, including 1280, the dialog is unchanged:
Text quote shows, and an incomplete deal still says "N to complete"
and stays disabled.

**2026-10-11**, New transaction on a phone. Under 600px the form is a
full-screen sheet and one column. The type names are a horizontal
row of pills, with the selected pill in view on open, and that row
scrolls away with the fields. The customer row is icon, name, and
clear on one line. The suggestion list closes when the amount is
focused. A deal that needs identification shows "ID needed for this
amount" and "Record the ID", which opens the client file's identity
editor and saves type, number, and expiry on the server, then
returns to the deal. A type and number typed only into the browser
is not how this sheet records an ID. The quote and the post button
stay on screen for the whole sheet, including with the keyboard
open, and the last field can scroll clear of them. The X is 44px.
If anything has been entered, it asks "Discard this deal?" with
Discard and Keep editing. Swap, Override, and Text quote are 44px
targets. With the bottom bar on the phone, the sheet covers the
bar, so the post button is not under it. Other dialogs still stop
above the bar. Wider than 600px, including 1280, the dialog matches main.

**2026-10-10**, Till close. A close names the mark the count was taken
against. The screen pins that mark when the first figure is entered
and keeps it until the day is closed or the count is cleared, so a
refresh in the middle of the count cannot close against a newer
drawer. If a deal or any other movement has changed the drawer since
that mark, the close is refused with "Money moved since you counted.
Count again." The old figures are not written back. A tab that posts
a close with no mark is told "The desk was updated. Reload, then
count again." A close of a drawer that has not moved still lands.
The mark is migration `040_till_balance_generation`. `039` is on main;
this file follows it.

**2026-10-10**, Vault float. Taking cash from a vault that has no opening
count is refused. The till is not credited, and nothing is subtracted
from a figure the book does not have. The message is "Open the vault
with a starting count first." Cash that arrives from a bank still posts.
The York FX demo states a vault opening, so a float on that desk comes
out of the safe.

**2026-10-10**, Demo vault. York FX populate states a vault opening
position once. A float of 500.00 CAD takes 500.00 out of that safe
and puts it in the drawer. A second populate leaves the safe where
the float left it. A desk that already has its history, and has
never stated a vault position, still gets this count: populate does
not return before that opening.

**2026-10-10**, Cash moves. An opened Move cash form, an issue-to-till form
(one key per currency), and a wholesale delivery form each keep one
idempotency key until that movement finishes, including a retry and a
second tap. Two requests that arrive together under that key replay
the one movement. A known key whose amount, currency, direction, or
the rest of the movement differs is refused, and nothing else moves.
A new form is a new movement.

**2026-10-10**, Cheque cashing. An opened cheque form keeps one idempotency
key until that cashing finishes, including a retry and a second tap.
The server also refuses a second live cheque at the same branch with
the same number and payer, and the same bank when both sides stored
one. A missing bank matches. A different bank is different paper. A
cheque that has cleared, been returned, or been reversed can be cashed
again. Migration 039. A book that already holds two live copies still
boots: the older copy stays held and is left out of the unique index
(`paper_guard` false). The newest copy is the row the index watches.

**2026-10-11**, Sanctions screening. The sample watchlist is not shown.
The Compliance screen, the header tile, Settings, and the dashboard
tile say screening is not connected. The tiles do not show a count.
The built `web/app/os.js` bundle is what Render serves, and it does
not contain a hits count. Demonstration wires are not counted as
filings. The client file does not offer a Persona check, does not
list the sample beneficiaries, and does not fill in an invented ID.
Settings billing
says nothing was charged. The Texts journey does not say a check was
sent. Philippines, Singapore
and Hong Kong stay false in `sanctionsListShips()`, and so does every
other pack. The Philippines line still states the owner's duty:
screen clients and counterparties, including against the ATC list,
freeze without delay, tell the AMLC the same day, and file an STR.
The compliance screens do not name a sanctions list, do not show a
hit count, and do not present a seeded subject as a screening
result. A teller sees that state on the Compliance screen. The
owner sees it on the Dashboard sanctions tile. A cashier's dock
does not include the Dashboard. The Store card for Compliance
AI Pro is tagged Planned and says screening is not connected yet.

**2026-10-07**, Tagged screen. Opening it threw `deskFacts is not defined`
because the follow-up list named that version number without
declaring it. The screen opens. Its flags refresh when the
trading day or the pack arrives, the same way the ledger does.

**2026-10-08**, phone layout. At 430px wide and under, windows fill the
desk. The menu bar keeps its buttons. A window header puts the title
on one line and the buttons on the next row. A card that holds a
table scrolls sideways, and so do the folder tabs; the right edge
fades so the cut is a scroll, not a clipped word. Rounded clips,
photos, and bars stay clipped. Settings stacks its list above the
form. The phone-width check opens sign-in, the Rate Board, Ledger,
Clients, Cash Drawer, Compliance, and Settings at 390px and at 360px.
A control cut off by overflow:hidden fails that check. Only a box
you can scroll counts as contained. A window title that meets a
window dot, or a module tab that meets the store or ID button, fails
that check too. The dots stay 12px. The tab bar ends before those
buttons. That check caught the menu clock still showing (it pushed
the power button off the screen), the window resize handle past the
edge, the Settings rail leaving the form a sliver, the 44px dots
covering the title, and the store and ID buttons covering the Ledger
tab. Those are fixed here. Tagged is not part of this change.

**2026-10-07**, Philippines pack. A new desk in the Philippines opens
on `pack-ph-v1`, in PHP. An existing desk is not moved. Money changing
and remittance require customer due diligence above 5,000 PHP. A bill,
an electronic transfer, a cheque, and virtual currency require it
above 100,000 PHP. Exactly those amounts do not. A single deal over
500,000 PHP is flagged. Deals in one banking day are not added
together, and the desk does not claim they are. The stricter reading
is a total within one banking day under RA 11521 section 2. AMLC
Regulatory Issuance No. 1, Series of 2021 (30 January 2021), states
one transaction and does not restate the day. That total is listed.
The open question is whether that issuance narrowed the statute. The
till does not add the day. Purpose and source of
funds are required only above 500,000 PHP. A cash payout over 500,000
PHP, or the foreign-currency equivalent, is refused. A sale of foreign
currency over 10,000 USD, or the equivalent, is refused. A missing or
stale rate blocks those conversions. The desk does not file to the
AMLC. No sanctions list is loaded. The desk says screening is not
connected. It does not name a sanctions list. It says Philippine
law requires the owner to screen clients and counterparties,
including against the ATC list, and on a match to freeze without
delay, tell the AMLC the same day, and file an STR. The owner does
this outside the desk.
Records are kept five years and are not deleted. The public site says
Not live. Canada remains the only Live country. See
`docs/PHILIPPINES_PACK.md`. Migration 038 stays. 029, 031, 033, 034,
035, 036, and 037 are already on main. 027 and 030 are still open
drafts.

**2026-10-07**, India pack. A new India desk opens on `pack-in-v1`.
A country with no pack is still not given Canada's. See
`docs/INDIA_PACK.md`.

**2026-10-07**, United Arab Emirates pack version 2. A new UAE desk
opens on `pack-ae-v2`. A desk already on `pack-ae-v1` stays there
until an administrator opts in (`POST /api/ledger/jurisdiction-pack/ae-v2`).
Posted deals keep the pack stamped on them. There is no cash threshold
report at AED 55,000. Foreign exchange identification is AED 3,500 or
more, and that floor cannot be raised. One foreign exchange of AED
35,000 or more requires purpose and source of funds. A money transfer
requires identification, purpose, and source of funds at any amount.
STR and SAR are goAML catalogue rows. Fund Freeze Report and Partial
Name Match Report (PMNR) are catalogue rows. Records are kept 5 years.
The 90 day and 45 day bands are not summed. Detail, sources, and the
gaps are in `docs/UAE_PACK.md`. Migration 036 stays. 029, 031, 033,
034, and 035 are already on main. 027 and 030 are still open drafts.

**2026-10-07**, United Kingdom pack v2. New GB and UK desks open on
`pack-gb-v2`: occasional customer due diligence at £12,000 or more,
transfers of funds of more than £800, no large-cash report, SAR to
the NCA, records kept five years. `pack-gb-v1` is unchanged until a
desk opts in. Posted deals keep their stamp. See `docs/UK_PACK.md`.

**2026-10-07**, Australia pack v2. New Australian desks open on
`pack-au-v2`. Desks on `pack-au-v1` stay until they opt in, and a
posted deal keeps its stamp. The foreign-exchange identification line
stays A$1,000 because Act s.39E items 9 and 10 exempt initial customer
due diligence below that for a cash bureau. It is not a zero line.
Remittance is every deal. The threshold transaction report counts cash
received or paid and does not add transactions together. The website
names IVTS, not IFTI. `docs/AUSTRALIA_PACK.md`.

**2026-10-07**, Serbia pack `pack-rs-v1`. New desks that pick Serbia
open on it, in dinars. Euro thresholds convert at the NBS middle rate
for the Belgrade day. A missing rate, or a rate for another day,
refuses an unidentified customer and does not use the market snapshot.
A teller can stop a suspicious attempt and save a draft. The desk does
not send it. Existing desks are not moved. The public pages list Serbia
as Available, not Live, and the euro identification lines as Assisted.
Detail is `docs/SERBIA_PACK.md`.

**2026-10-07**, EU AMLR 2027. New European Union desks open on
`pack-eu-v2`. Cash identification is 3,000 EUR. Full customer due
diligence is 10,000 EUR for an occasional transaction, and 1,000 EUR
for a transfer of funds. There is no EU large-cash report. The
suspicious-transaction report has no amount. The pack applies from
10 July 2027, and the desk says so until that date. `pack-eu-v1`
is unchanged. An owner on version 1 can opt in. The desk's own
identification number moves only the cash line. Linked transactions
and the Article 80 cash payment limit are not enforced.
`docs/EU_AMLR_PACK.md`.

**2026-10-06**, international baseline. A country with no pack is not
given Canada's and is not paused. It operates under `pack-intl-v1`.
Cash foreign exchange is identified at 3,000 USD or more; remittance,
electronic transfer, and virtual currency at 1,000 USD or more; the
large-cash record is 10,000 USD in a fixed 24-hour window. Those USD
lines convert at the newest market snapshot, rounded down to the
cent, and the rate and its timestamp are stored on the deal. The
till reads those converted lines. A missing or stale snapshot (older
than 24 hours) leaves them unset, so identification and the purpose
and source of funds are required on every deal. Settings says that
in those words when the rate is missing. A baseline desk
that names no home currency books in USD. Compliance names
International baseline (FATF), no regulator, and the three generic
reports in plain words. A following line reads the converted home
amount and the US-dollar source in one sentence. A stricter line
names the desk's own figure and the converted baseline separately.
It does not fall back to Canada or FINTRAC. The new-transfer form
treats the typed amount as home currency. A send adds the fee; a
receive uses the payout. That figure is compared with the remittance
line and the desk's own identification line, and the lower one binds.
A missing or stale rate requires identification. A desk already on
the Canada pack version 1 still uses that pack's single line, in
Canadian dollars. A new Canada desk opens on version 2. See
docs/CANADA_PACK.md. The rate tape quotes every
market mid in the desk's home currency (`home per unit = CAD per unit
÷ CAD per home`). The change is that home cross now against the
snapshot about 24 hours earlier. No earlier snapshot, or a current
snapshot older than 24 hours, shows no change percent. An unknown
home currency returns an empty tape, not a Canadian one. The home
currency is not a row on its own tape. When the home rate is missing
the tape shows the published board and no change. A Canada desk's
tape stays Canadian dollars per unit. Foreign cash on any other desk
is valued for identification at the published board's home-per-unit
mid, the same mid the server uses; no mid requires identification.
Deal prices still come from that board. A missing rate is shown as
unavailable. Pipeline, settlement,
and the other desk screens label money in the home currency; a
Canada desk still reads CAD. CurrencyDesk's own subscription prices
stay in Canadian dollars.
The till and Settings show
the international-rules disclaimer, and the threshold editors stay
available. The regulator field is empty. Migration 028 points CAD,
empty, or null home currency at the Canada pack, and every other home
currency at the baseline. The known-wrong country packs are not
assigned. A country pack whose identification lines all equal its
single column still posts on that column. Canada pack version 2 is
the exception, and it is described in docs/CANADA_PACK.md. A new
UAE desk opens on `pack-ae-v2`, which reads one line per kind of deal.
A desk already on `pack-ae-v1` stays there until an administrator opts
in. A blank
identification answer at setup is not filled with the report line.

Prior stamp **2026-10-05**, first-run tour. The tour does not open or raise a window.
A step runs only when that window is already open and in front. Until
then the card offers Open the till or Open the dashboard, and only that
click opens it. The card sits in a gap, clear of the shop figures, the
drawer, the count, and the file list. Skip and Open stay off the desk's
own controls, and the card moves if one shows up underneath them. Skip
stays on the card. Reconcile
and close is not a step. That panel is the close, and the tour does not
count or close cash to make it presentable. Skip or finish is a per-person preference in the
desk document, so a refresh does not bring the tour back. Papers and
identification standing are unchanged.
The KYC badge and identification standing were already separate reads
(a document number on the record, versus the standing the desk stores);
this tour does not write either.

Prior stamp **2026-09-30**, operator file folder. Supporting papers (proof of address,
source of funds, corporate filings) are `supporting_file` rows on
`desk_client_images`. The client record lists them without the bytes;
opening one writes an audit row. A file does not change identification.
The admin desk tile's client count and process standing come from
`desk_clients`. Gallery photos are still browser-only.

Prior stamp **2026-09-30**, platform-operator MFA (issue #33): `/admin` sign-in requires
TOTP once the operator has enrolled. First sign-in enrolls (otpauth URI
shown once; backup codes are scrypt hashes and single-use). The secret is
AES-256-GCM, keyed only from `PLATFORM_MFA_KEY` (required in production;
development and tests use a fixed pepper and never `DATABASE_URL`), not
stored beside the ciphertext. Desk `/login` is unchanged. Until that first
enrollment, an existing password session can still call the admin API —
that is the window in which the current operator sets the authenticator
up, and the panel itself will not open until they do. The session is
the staff user who proved the password, including a desk staff id that
is the platform owner. The browser seam signs that operator in through
the same door, so the panel renders.

Prior stamp **2026-09-30**, signup mobile reaches the admin call. A Canada desk's
setup mobile fills an empty `enquiries.details.phone` at signup or
launch. The applications record shows the call confirmation and
transcript; recordings are not kept. No automatic dial.

Prior stamp **2026-09-11**, product-demo desk on York FX: staff id `demo` (one-shot
`DEMO_STAFF_BOOTSTRAP`) and opt-in `DEMO_POPULATE=1` activity seeder.
Posted through the existing ledger/quote/client services; other tenants
are out of scope. `docs/DEMO_DESK.md`.

Prior stamp **2026-09-09**, storefront SMS holds and rate-board margins are
`numeric`; the public quote path uses Decimal (audit Slice F). JSON
still returns numbers so the storefront `typeof === 'number'` contract
is unchanged. Twilio delivery is unchanged.

Prior stamp **2026-09-09**, `POST /api/quotes` accepts any valid ISO-style currency
code (uppercase 3 letters). The four-way CAD/USD/EUR/GBP enum on
`createBody` is gone; pair and desk-set policy stay in the quote
service. Audit Slice E.

Prior stamp **2026-09-09**, multi-till/workspace resolution (#34): unscoped money
routes use the session workspace rather than "the only workspace at this
branch". The day-at-the-desk seam spec runs in normal order on its own
till. Public `GET /api/health` still pings the database (trivial tenant
read) and returns 503 when that read fails.

Prior stamp **2026-09-09**, `PLATFORM_ADMIN_BOOTSTRAP` is one-shot (`ensurePlatformAdmin`
creates if missing; never overwrites an existing operator password). Issue
#31. Render should still drop the env var after first sign-in.

Prior stamp **2026-09-04**, Engineering standards audit of `main` at
`f31cf21` (#44). Scorecard, residual-issue verification, and proposed
two-line slice end states: `docs/STANDARDS_AUDIT.md`. No product behaviour
changed in that audit.

Prior stamp **2026-08-17** (`90a3890`, #43; recorded on `main` by #44):
live `/login` and `/app` serve `/web/app/os.js` with no unpkg, Babel, or
`react.development`. No must-fix inside the locked compiled-OS slice.
Residual, not blocking: the uncompiled editor shells remain fetchable at
`/CurrencyDesk OS.html` and `/admin.html`; `/onboarding` still lists unpkg
React production URLs in its bundler template. Neither is a product-route
regression. Review this stamp — and every section above — whenever a PR
changes what is true.

### CD-206 deterministic local password seam (16 Nov 2026)
The browser seam no longer depends on external HIBP uptime: its local-only
entry installs exact range-response fixtures while running the real password
rules, parser and refusal path. Production and hosted staging checking is
unchanged and remains fail-closed. Tests cover leaked/unavailable refusals,
runtime boundaries, abort handling, and browser recovery with a clean phrase.
The earlier CD221 55912b2e breach-provider timeout and 11834f2e tour-motion failure remain
retained evidence; this bounded fixture does not establish full acceptance.

### CD-206 hosted walkthrough display corrections (16 Nov 2026)
Hosted staging 900cfaa completed fresh synthetic signup through a real owner workspace and logout. Returning login still needs the coordinated CD221 integration. The walkthrough found a duplicate registration skip hint and a prototype `yorkfx` desk-record title: the page now consumes the verified resume workspace and the complete pack hint, with the operating name as the title fallback. No server, auth, schema, legal wording or billing changes. CD206 remains In progress.

### CD-206 Astra server correction candidate (15 Nov 2026)
Server review has corrected credential/provider boundaries, proof concurrency, legacy bypass/privacy, and transactional payment activation. Migration 079 preserves the explicit every-exchange ID choice. This is bounded server work, not slice acceptance: UI/Day 1/tour and the integration gaps recorded in docs/ONBOARDING.md remain; ticket stays In progress. CTO protected-surface approval and end-to-end provider/payment/browser verification remain required.
