# Quote Service

`POST /api/quotes` accepts only `customerId`, `from`, `to`, `inputAmount`,
`feeCad`, direction, and optional `supersedesQuoteId`. The server resolves the
session scope, loads the newest published board in that exact branch, and
returns decimal-string quote terms with publication and market-snapshot
lineage. Raw browser rates are never accepted.

The current Canadian pilot accepts an exchange only when CAD is exactly one
leg. This is a pilot configuration, not a universal product rule; a future
jurisdiction-pack migration will make home currency legal-entity specific.

Direction semantics: `customer_buy_foreign` means CAD to foreign currency and
uses the board's **We Sell** margin. `customer_sell_foreign` means foreign
currency to CAD and uses **We Buy**. `customerRate` is always output units per
input unit; `marketMid` remains CAD per unit of foreign currency.

Endpoints: `POST /api/quotes/preview`, `POST /api/quotes`, `GET /api/quotes/:quoteId`,
`POST /api/quotes/:quoteId/cancel`, `POST /api/quotes/:quoteId/override`, and
`POST /api/quotes/:quoteId/post`. Preview takes the same pair, amount, fee,
and direction, runs `calculateQuoteTerms`, and writes nothing. The exchange
card shows only a frozen quote: both amounts and `customerRate`. The figure
on the card before that freeze is the preview.

Active quotes expire after `QUOTE_TTL_SECONDS`: a whole number of seconds from 1 to 300, and 60 when it is missing or anything else (`server/src/quotes/ttl.ts`, CD-56).
`RATE_BOARD_MAX_AGE_SECONDS` defaults to 300. `QUOTE_OVERRIDE_MAX_DEVIATION`
defaults to `0.05` (5%). All money and rate response fields are decimal
strings.

Overrides require `rates:override`, a reason, active scope, and a rate within
the configured deviation. The original quote rate and market mid are retained;
the override record stores the changed rate, output, spread, actor, timestamp,
and reason.

Posting requires non-empty `purpose` and `sourceOfFunds` (maximum 500
characters each) in addition to an idempotency key. It verifies the active,
unexpired quote and calls the ledger with frozen terms. The ledger re-reads the
scoped quote, Decimal-compares every financial and lineage term, creates the
transaction, journal, till movements, audit event, receipt response, and quote
status transition atomically.

For this Canadian pilot, `feeCad` is separate CAD tender, not part of the
exchange input. The journal records it as a dedicated `till:CAD` debit and
`revenue:fee` credit. Quote-originated transactions permanently retain quote
ID, market mid, publication ID, snapshot ID, source type, and optional override
ID; later board publications cannot alter that history.

Stable failures include `AUTHENTICATION_REQUIRED`, `SCOPE_DENIED`,
`AUTHORIZATION_DENIED`, `INVALID_REQUEST`, `RATE_NOT_AVAILABLE`,
`RATE_PUBLICATION_STALE`, `QUOTE_NOT_FOUND`, `QUOTE_NOT_ACTIVE`,
`QUOTE_EXPIRED`, `QUOTE_MISMATCH`, `OVERRIDE_LIMIT_EXCEEDED`, and the ledger
posting failures documented in `LEDGER_POSTING_API.md`.

The API is intentionally fail-closed until a workspace has relational ledger
principals, customers, and till balances. The browser OS posts through these
endpoints (`os-src/cdos-backend.js` → `POST /api/quotes`, `/override`,
`/post`); provisioning creates the workspace rows at onboarding. The
original single-CAD-leg pilot constraint has been generalised — desks with
`allow_cross_currency` post foreign-to-foreign deals
(`docs/JURISDICTION_PACK_ARCHITECTURE.md`).
