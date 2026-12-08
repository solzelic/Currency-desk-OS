-- Server errors, one row per distinct failure, counted.
-- Holds an error's class name, the registered route, the status sent and
-- the places in our own code its stack passes through. Never the error's
-- message and never the URL: both can hold customer data.

CREATE TABLE IF NOT EXISTS server_errors (
  fingerprint text PRIMARY KEY,
  kind text NOT NULL,
  name text NOT NULL,
  sql_state text,
  where_at text NOT NULL,
  method text,
  status integer,
  frames jsonb NOT NULL DEFAULT '[]',
  count integer NOT NULL DEFAULT 1,
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  last_commit text,
  resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS server_errors_last_seen_idx ON server_errors(last_seen);
