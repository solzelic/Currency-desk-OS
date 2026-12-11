# Quote Invariants

- A quote is scoped to tenant, legal entity, branch, workspace, till, customer,
  and creator. A supplied out-of-scope workspace fails closed.
- An active quote freezes input, output, rate, market mid, fee (the pricing
  fee and the fee charged), spread, board publication, and snapshot lineage. Later board publications do not alter it.
- Activated quote terms are immutable in PostgreSQL. Status may progress from
  active to expired, cancelled, or posted; posted and cancelled quotes cannot
  be posted.
- A re-quote creates a new quote referencing `supersedes_quote_id`; it does not
  alter the original financial terms.
- Ledger posting consumes the frozen quote terms and validates quote scope,
  expiry, customer, permission, liquidity, idempotency, and balanced journal.
- The fee is still separate CAD tender. It is explicit in receipt, till
  movements, and the CAD functional-currency journal.
- **Amended (CD-14, #457, 11 December 2026)**: the server prices the fee.
  `pricing_fee_cad` is the shop's fee from Settings (`defaultFee`,
  `feeTiers`, an exact port of the browser's `feeFor`,
  `server/src/rates/deal-fee.ts`). `fee_cad` is the fee charged. When the
  request sends no fee, the two are the same. Staff may charge another fee.
  The quote then also keeps who changed it, when (database clock) and an
  optional reason. An active quote freezes all of these
  (`quote_terms_immutable`, migration 101), and the posted transaction
  copies them.
- A fee charged under the pricing fee by more than `feeDiscountWarnPct`
  (default 50) needs, at post, either the teller's acceptance of a warning
  (`feeDiscountApproval` "warn", recorded as `fee_warning_accepted`) or a
  supervisor's, branch manager's or administrator's step-up token for that
  quote (`deal.fee.approve`, "approve", recorded as `fee_approved_by`). A
  raised fee never asks. Every posted fee other than the pricing fee is in
  `audit_events` as `deal.fee_changed`.
- On a Canadian desk, the ID line, the large-cash line, `cash_in_home` and
  the 24-hour total count the cash handed over, including the fee, counted
  once (`cashWithFee`, FINTRAC LCTR guidance). A fee cut that moves a deal
  from at or over a line to under it is refused ("This fee cannot be
  changed. Ask a supervisor.") and logged as `deal.fee_change_refused`.
  Other packs' lines are unchanged. `POST /api/ledger/exchanges` has no
  pricing fee, so it has no such check.
- A quote-originated transaction retains `quote_id`, `market_mid`, rate-board
  publication and market-snapshot IDs, rate source type, and any override ID.
  The posted transaction is append-only, so later board or quote changes cannot
  change historical lineage.
- The Canadian pilot originally required exactly one CAD currency leg.
  **Amended**: desks whose jurisdiction pack sets `allow_cross_currency`
  post foreign-to-foreign deals — two frozen board rows, margin on both
  legs (`docs/JURISDICTION_PACK_ARCHITECTURE.md`,
  `server/tests/cross-currency.postgres.test.ts`).

Current limitations: no live KYC provider or production market-data assurance;
the newest market snapshot is associated when available but publication-to-
snapshot provenance is not yet a database foreign key. Override policy and
limits require product, compliance, and legal approval before production use.
