/* Simulated shops (CD-323): the checks a simulated day must pass.
   Read only. Each check returns what it found, so a failing run says
   which deal or currency is out, not only that something is. */
import Decimal from "decimal.js";
import type pg from "pg";

export type SimScope = {
  tenantId: string;
  legalEntityId: string;
  branchId: string;
  workspaceId: string;
  tillId: string;
};

/* Every posted deal's journal: debits equal credits. */
export async function unbalancedDeals(pool: pg.Pool, scope: SimScope): Promise<string[]> {
  const found = await pool.query(
    `SELECT t.transaction_id
       FROM ledger_transactions t
       JOIN ledger_journal_entries j ON j.transaction_id = t.transaction_id
      WHERE t.tenant_id = $1 AND t.legal_entity_id = $2 AND t.branch_id = $3
      GROUP BY t.transaction_id
     HAVING sum(CASE WHEN j.side = 'debit' THEN j.amount_cad ELSE 0 END)
         <> sum(CASE WHEN j.side = 'credit' THEN j.amount_cad ELSE 0 END)`,
    [scope.tenantId, scope.legalEntityId, scope.branchId],
  );
  return found.rows.map((row) => String(row.transaction_id));
}

/* Deals with no journal at all are as wrong as unbalanced ones. */
export async function dealsWithoutJournal(pool: pg.Pool, scope: SimScope): Promise<string[]> {
  const found = await pool.query(
    `SELECT t.transaction_id
       FROM ledger_transactions t
      WHERE t.tenant_id = $1 AND t.legal_entity_id = $2 AND t.branch_id = $3
        AND NOT EXISTS (SELECT 1 FROM ledger_journal_entries j WHERE j.transaction_id = t.transaction_id)`,
    [scope.tenantId, scope.legalEntityId, scope.branchId],
  );
  return found.rows.map((row) => String(row.transaction_id));
}

export type TillGap = { currency: string; expected: string; held: string };

/* The till holds what it opened with, plus every cash movement in,
   minus every one out. Opening is what the harness counted in before
   the first deal. A currency the till never opened with starts at 0.
   This is also what the harness counts at close: the simulated drawer
   holds exactly what the deals put there. */
export async function tillExpected(
  pool: pg.Pool,
  scope: SimScope,
  opening: Record<string, string>,
): Promise<Map<string, Decimal>> {
  const moved = await pool.query(
    `SELECT m.currency,
            sum(CASE WHEN m.direction = 'in' THEN m.amount ELSE -m.amount END)::text AS net
       FROM ledger_till_movements m
       JOIN ledger_transactions t ON t.transaction_id = m.transaction_id
      WHERE t.tenant_id = $1 AND t.legal_entity_id = $2 AND t.branch_id = $3
        AND t.workspace_id = $4 AND t.till_id = $5
      GROUP BY m.currency`,
    [scope.tenantId, scope.legalEntityId, scope.branchId, scope.workspaceId, scope.tillId],
  );
  const expected = new Map<string, Decimal>();
  for (const [currency, amount] of Object.entries(opening)) expected.set(currency.trim(), new Decimal(amount));
  for (const row of moved.rows) {
    const currency = String(row.currency).trim();
    expected.set(currency, (expected.get(currency) ?? new Decimal(0)).add(new Decimal(String(row.net))));
  }
  return expected;
}

export async function tillGaps(
  pool: pg.Pool,
  scope: SimScope,
  opening: Record<string, string>,
): Promise<TillGap[]> {
  const expected = await tillExpected(pool, scope, opening);
  const held = await pool.query(
    `SELECT currency, available_amount::text AS amount
       FROM ledger_till_balances
      WHERE tenant_id = $1 AND legal_entity_id = $2 AND branch_id = $3
        AND workspace_id = $4 AND till_id = $5`,
    [scope.tenantId, scope.legalEntityId, scope.branchId, scope.workspaceId, scope.tillId],
  );
  const holding = new Map<string, Decimal>();
  for (const row of held.rows) holding.set(String(row.currency).trim(), new Decimal(String(row.amount)));
  const gaps: TillGap[] = [];
  for (const currency of new Set([...expected.keys(), ...holding.keys()])) {
    const want = expected.get(currency) ?? new Decimal(0);
    const have = holding.get(currency) ?? new Decimal(0);
    if (!want.eq(have)) gaps.push({ currency, expected: want.toFixed(2), held: have.toFixed(2) });
  }
  return gaps.sort((a, b) => a.currency.localeCompare(b.currency));
}
