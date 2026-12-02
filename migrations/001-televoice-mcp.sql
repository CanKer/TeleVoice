ALTER TABLE voice_receipt
  ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'pl' CHECK (language IN ('pl', 'ru')),
  ADD COLUMN IF NOT EXISTS mcp_approved boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS televoice_oauth_code (
  digest text PRIMARY KEY,
  challenge text NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS televoice_oauth_session (
  access_digest text PRIMARY KEY,
  refresh_digest text NOT NULL UNIQUE,
  access_until timestamptz NOT NULL,
  refresh_until timestamptz NOT NULL
);
