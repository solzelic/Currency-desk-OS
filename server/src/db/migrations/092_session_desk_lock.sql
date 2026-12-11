-- A locked desk is locked on the server (CD-319). Lock desk sets this on
-- the session; a right PIN from the same person clears it. While it is
-- set the server answers every request on that session with 423, except
-- the PIN check, switching person, signing out and "who am I".
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS desk_locked_at timestamptz;
