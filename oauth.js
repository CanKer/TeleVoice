import { createHash, createHmac, randomBytes } from 'node:crypto';
import { equal } from './voice.js';

export const issuer = 'https://televoice696969.vercel.app';
export const resource = issuer + '/api/mcp';
export const resourceMetadata = issuer + '/.well-known/oauth-protected-resource/api/mcp';
export const scope = 'televoice';
export const deliveryScope = 'televoice:send';
const scopes = [scope, deliveryScope, 'offline_access'];
const client = 'https://chatgpt.com/oauth/client.json';
const callback = 'https://chatgpt.com/connector_platform_oauth_redirect';
const accessSeconds = 900;
const randomToken = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('base64url');
const digest = (secret, type, value) =>
  createHmac('sha256', secret).update('televoice-oauth:' + type + ':' + value).digest('hex');
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;

export const protectedResource = {
  resource,
  authorization_servers: [issuer],
  scopes_supported: [scope, deliveryScope],
  bearer_methods_supported: ['header'],
};
export const authorizationServer = {
  issuer,
  authorization_endpoint: issuer + '/oauth/authorize',
  token_endpoint: issuer + '/oauth/token',
  scopes_supported: scopes,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  token_endpoint_auth_methods_supported: ['none'],
  code_challenge_methods_supported: ['S256'],
  client_id_metadata_document_supported: true,
  authorization_response_iss_parameter_supported: true,
};

export function bearerChallenge(error, required = scope) {
  return `Bearer resource_metadata="${resourceMetadata}", scope="${required}"` +
    (error ? `, error="${error}", error_description="Connect to TeleVoice again"` : '');
}

export async function authenticateMcp(header, secret, query) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header ?? '');
  if (!match || !secret) return null;
  const [row] = await query(
    'SELECT direct_send FROM televoice_oauth_session WHERE access_digest=$1 AND access_until>now()',
    [digest(secret, 'access', match[1])],
  );
  return row ? { directSend: row.direct_send === true } : null;
}

export function clientAuthorized(params) {
  return params.get('client_id') === client && params.get('resource') === resource &&
    params.get('redirect_uri') === callback;
}

export function requestsDirectDelivery(params) {
  return params.get('scope')?.split(/ +/).includes(deliveryScope) ?? false;
}

export function authorizationParams(params) {
  const requested = params.get('scope')?.split(/ +/).filter(Boolean) ?? [];
  return clientAuthorized(params) && params.get('response_type') === 'code' &&
    params.get('code_challenge_method') === 'S256' && tokenPattern.test(params.get('code_challenge') ?? '') &&
    (params.get('state')?.length ?? 0) <= 1024 &&
    requested.every(value => scopes.includes(value));
}

let clientCacheUntil = 0;

export async function verifyChatGptClient(request = fetch) {
  if (Date.now() < clientCacheUntil) return true;
  const response = await request(client, { redirect: 'error', signal: AbortSignal.timeout(6000) });
  if (!response.ok) return false;
  const metadata = await response.json();
  const verified = metadata.client_id === client && metadata.redirect_uris?.includes(callback) &&
    (metadata.token_endpoint_auth_methods_supported?.includes('none') ||
      metadata.token_endpoint_auth_method === 'none');
  if (verified && request === fetch) clientCacheUntil = Date.now() + 3600000;
  return verified;
}

export async function authorizeOwner(params, secret, query) {
  if (!authorizationParams(params) || !equal(params.get('owner_token'), secret)) return null;
  const code = randomToken();
  await query(
    `INSERT INTO televoice_oauth_code(digest,challenge,expires_at,direct_send)
     VALUES ($1,$2,now()+interval '5 minutes',$3)`,
    [digest(secret, 'code', code), params.get('code_challenge'), requestsDirectDelivery(params)],
  );
  const destination = new URL(callback);
  destination.searchParams.set('code', code);
  destination.searchParams.set('iss', issuer);
  if (params.has('state')) destination.searchParams.set('state', params.get('state'));
  return destination.href;
}

export async function exchangeToken(params, secret, query) {
  if (params.get('client_id') !== client || params.has('client_secret') || params.has('client_assertion')) {
    return { error: 'invalid_client' };
  }
  if (params.get('resource') !== resource) return { error: 'invalid_target' };
  const grant = params.get('grant_type');
  const access = randomToken();
  const refresh = randomToken();
  const next = [digest(secret, 'access', access), digest(secret, 'refresh', refresh)];
  let rows;
  if (grant === 'authorization_code') {
    const code = params.get('code') ?? '';
    const verifier = params.get('code_verifier') ?? '';
    if (!clientAuthorized(params) || !tokenPattern.test(code) ||
        !verifierPattern.test(verifier)) return { error: 'invalid_grant' };
    rows = await query(
      `WITH claimed AS (
         DELETE FROM televoice_oauth_code
         WHERE digest=$3 AND challenge=$4 AND expires_at>now() RETURNING direct_send
       )
       INSERT INTO televoice_oauth_session(access_digest,refresh_digest,access_until,refresh_until,direct_send)
       SELECT $1,$2,now()+interval '15 minutes',now()+interval '30 days',direct_send FROM claimed
       RETURNING direct_send`,
      [...next, digest(secret, 'code', code), hash(verifier)],
    );
  } else if (grant === 'refresh_token') {
    const previous = params.get('refresh_token') ?? '';
    if (!tokenPattern.test(previous)) return { error: 'invalid_grant' };
    rows = await query(
      `UPDATE televoice_oauth_session
       SET access_digest=$1, refresh_digest=$2, access_until=now()+interval '15 minutes'
       WHERE refresh_digest=$3 AND refresh_until>now() RETURNING direct_send`,
      [...next, digest(secret, 'refresh', previous)],
    );
  } else {
    return { error: 'unsupported_grant_type' };
  }
  return rows.length ? {
    access_token: access, token_type: 'Bearer', expires_in: accessSeconds,
    refresh_token: refresh, scope: [scope, ...(rows[0].direct_send ? [deliveryScope] : []), 'offline_access'].join(' '),
  } : { error: 'invalid_grant' };
}
