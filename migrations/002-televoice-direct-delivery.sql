ALTER TABLE televoice_oauth_code
  ADD COLUMN IF NOT EXISTS direct_send boolean NOT NULL DEFAULT false;

ALTER TABLE televoice_oauth_session
  ADD COLUMN IF NOT EXISTS direct_send boolean NOT NULL DEFAULT false;
