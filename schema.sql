CREATE TABLE IF NOT EXISTS voice_receipt (
  id uuid PRIMARY KEY,
  digest text NOT NULL,
  state text NOT NULL,
  provider_request_id text,
  character_cost text,
  message_id bigint,
  file_id text,
  audio text,
  expires_at timestamptz
);
