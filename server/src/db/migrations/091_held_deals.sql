-- Deals on hold, kept by the server (CD-317). A deal a person leaves
-- before posting is kept here: who held it, the customer if one was
-- chosen, and what the deal was (type, currencies, the amount as typed).
-- Nothing in it is money that moved: a held deal posts nothing and moves
-- no till cash. It ends when it is picked up, dropped, posted, or when
-- its keep time runs out (expires_at). Rows are never deleted.
CREATE TABLE IF NOT EXISTS held_deals (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  branch_id text NOT NULL,
  held_by text NOT NULL,
  customer text,
  deal jsonb NOT NULL DEFAULT '{}'::jsonb,
  held_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  released_at timestamptz,
  released_by text,
  release_reason text
);
CREATE INDEX IF NOT EXISTS held_deals_open_idx ON held_deals (tenant_id, branch_id, held_by) WHERE released_at IS NULL;
-- How long a held deal is kept, in minutes, for the whole shop. Empty
-- means the default, one day. Set by the owner in Settings, Deals.
ALTER TABLE legal_entities ADD COLUMN IF NOT EXISTS held_deal_keep_minutes integer;
