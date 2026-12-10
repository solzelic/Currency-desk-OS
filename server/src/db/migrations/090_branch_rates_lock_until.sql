-- Lock rates for a while: a lock may carry the time it ends. Empty means
-- the lock holds until someone unlocks it, as before. Past that time the
-- branch reads as unlocked; nothing has to run to end it.
ALTER TABLE branches ADD COLUMN IF NOT EXISTS rates_locked_until timestamptz;
