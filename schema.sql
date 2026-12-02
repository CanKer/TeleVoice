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

CREATE TABLE IF NOT EXISTS secretary_binding (
  owner_id text NOT NULL,
  peer_id text NOT NULL,
  connection_id text NOT NULL,
  enabled boolean NOT NULL,
  connection_update bigint NOT NULL,
  last_incoming_at bigint,
  PRIMARY KEY (owner_id, peer_id)
);

CREATE TABLE IF NOT EXISTS secretary_delivery (
  source_id uuid NOT NULL REFERENCES voice_receipt(id),
  owner_id text NOT NULL,
  peer_id text NOT NULL,
  connection_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('sending', 'sent', 'rejected', 'unknown')),
  message_id bigint,
  PRIMARY KEY (source_id, owner_id, peer_id)
);
