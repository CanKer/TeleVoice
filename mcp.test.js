import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createMcpServer } from './api/mcp.js';
import oauthHandler from './api/oauth.js';
import { authenticateMcp, authorizeOwner, deliveryScope, exchangeToken, issuer, resource } from './oauth.js';
import { secretaryRequest } from './server.js';

const env = {
  DATABASE_URL: 'mock',
  TELEGRAM_BOT_TOKEN: 'mock',
  SECRETARY_OWNER_ID: '111',
  SECRETARY_PEER_ID: '222',
  SECRETARY_SOURCE_RECEIPT_ID: '49fafce6-c5b0-46ba-8ada-442854d84bc0',
  AUDIO_KEY: Buffer.alloc(32).toString('base64'),
  ELEVENLABS_API_KEY: 'mock',
  ELEVENLABS_VOICE_ID: 'test-voice',
  NEON_BRANCH_ID: 'br-test',
  NEON_FUNCTION_HOST_SUFFIX: '.compute.example.neon.tech',
};
const base = { id: '7d67bc76-201b-4368-a337-07883a1199f8', recipientId: '222', text: 'Exact approved text' };

function fakeVoiceServices() {
  let row;
  const requests = [];
  let sent = 0;
  return {
    requests,
    get sent() { return sent; },
    get language() { return row?.language; },
    async query(sql, args) {
      if (sql.includes('SELECT connection_id')) return [{ connection_id: 'binding' }];
      if (sql.includes('to_regclass')) return [{ ready: true }];
      if (sql.startsWith('UPDATE voice_receipt SET audio=NULL')) return [];
      if (sql.startsWith('INSERT INTO voice_receipt')) {
        if (row) return [];
        row = { id: args[0], digest: args[1], language: args[2], state: 'generating', approved: false };
        return [row];
      }
      if (sql.startsWith('SELECT digest')) return row ? [row] : [];
      const matches = row?.id === args[0] && row.digest === args[1] &&
        row.language === args[2] && row.state === 'ready';
      if (sql.startsWith('SELECT audio')) return matches ? [row] : [];
      if (sql.includes('SET mcp_approved=true')) {
        if (!matches) return [];
        row.approved = true;
        return [row];
      }
      if (sql.includes("SET state='sending'")) {
        if (!matches || (args[3] && !row.approved)) return [];
        row.state = 'sending';
        row.approved = false;
        return [{ audio: row.audio }];
      }
      if (sql.includes("SET state='ready'")) {
        row.state = 'ready';
        row.audio = args[1];
        row.character_cost = args[3];
      } else if (sql.includes("SET state='delivered'")) {
        row.state = 'delivered';
        row.message_id = args[1];
      } else {
        assert.fail('Unexpected SQL');
      }
      return [];
    },
    async request(url, options) {
      if (url.includes('.neon.tech')) return new Response('Hello from Neon Functions');
      if (url.endsWith('/getBusinessConnection')) return Response.json({ ok: true, result: {
        id: 'binding', is_enabled: true, user: { id: 111 }, user_chat_id: 111, rights: { can_reply: true },
      } });
      if (url.endsWith('/sendVoice')) {
        sent++;
        assert.equal(await options.body.get('voice').text(), 'test-audio');
        return Response.json({ ok: true, result: {
          message_id: 42, voice: { file_id: 'file' }, business_connection_id: 'binding',
          chat: { type: 'private', id: 222 }, from: { id: 111 },
        } });
      }
      assert.match(url, /\/text-to-speech\/test-voice\?output_format=mp3_44100_128$/);
      requests.push(JSON.parse(options.body));
      return new Response('test-audio', { headers: { 'x-character-count': '21' } });
    },
  };
}

test('defaults to Polish, persists language, and accepts an explicit Polish retry', async () => {
  const deps = fakeVoiceServices();
  const call = params => secretaryRequest({ ...base, mode: 'prepare', ...params }, env, deps);
  assert.equal((await call({})).state, 'ready');
  assert.equal((await call({ language: 'pl' })).state, 'ready');
  assert.deepEqual(deps.requests, [{
    text: base.text, model_id: 'eleven_v3', language_code: 'pl', voice_settings: { stability: 1 },
  }]);
  assert.equal(deps.language, 'pl');
  assert.equal((await call({ language: 'ru' })).state, 'approval_conflict');
  assert.equal(deps.requests.length, 1);
});

test('binds Russian receipts to ru and rejects unsupported languages and different destinations', async () => {
  const deps = fakeVoiceServices();
  const call = params => secretaryRequest({ ...base, mode: 'prepare', ...params }, env, deps);
  for (const language of ['es', 'PL', null]) {
    assert.deepEqual(await call({ language }), { error: 'unsupported_language' });
  }
  assert.equal((await call({ recipientId: '333', language: 'ru' })).state, 'approval_mismatch');
  assert.equal(deps.requests.length, 0);
  assert.equal((await call({ language: 'ru' })).state, 'ready');
  assert.equal(deps.language, 'ru');
  assert.deepEqual(deps.requests, [{ text: base.text, model_id: 'eleven_v3', language_code: 'ru' }]);
  assert.equal((await call({ mode: 'listen' })).state, 'preview_unavailable');
});

test('owner approval authorizes only the matching receipt and delivery consumes it atomically', async () => {
  const deps = fakeVoiceServices();
  const call = (mode, overrides = {}) => secretaryRequest(
    { ...base, language: 'ru', mode, ...overrides }, env, { ...deps, requireApproval: mode === 'send_prepared' },
  );
  assert.equal((await call('send_prepared')).state, 'preview_unavailable');
  assert.equal((await call('prepare')).state, 'ready');
  assert.equal((await call('send_prepared', { approved: true })).state, 'approval_required');
  assert.equal((await call('approve_prepared', { text: base.text + '!' })).state, 'preview_unavailable');
  assert.equal((await call('approve_prepared', { language: 'pl' })).state, 'preview_unavailable');
  assert.equal((await call('send_prepared')).state, 'approval_required');
  assert.equal(deps.sent, 0);
  assert.equal((await call('approve_prepared')).state, 'approved');
  await Promise.all([call('send_prepared'), call('send_prepared')]);
  assert.equal((await call('send_prepared')).state, 'delivered');
  assert.equal(deps.sent, 1);
  assert.equal(deps.requests.length, 1);
});

function fakeOAuthDatabase() {
  const codes = new Map();
  const sessions = new Map();
  return async (sql, [first, second, third, fourth]) => {
    if (sql.startsWith('INSERT INTO televoice_oauth_code')) {
      codes.set(first, { challenge: second, direct_send: third });
      return [];
    }
    if (sql.startsWith('WITH claimed')) {
      const code = codes.get(third);
      if (code?.challenge !== fourth) return [];
      codes.delete(third);
      sessions.set(first, { refresh: second, direct_send: code.direct_send });
      return [{ direct_send: code.direct_send }];
    }
    if (sql.startsWith('UPDATE televoice_oauth_session')) {
      const current = [...sessions].find(([, item]) => item.refresh === third);
      if (!current) return [];
      sessions.delete(current[0]);
      sessions.set(first, { ...current[1], refresh: second });
      return [{ direct_send: current[1].direct_send }];
    }
    if (sql.startsWith('SELECT')) return sessions.has(first) ? [sessions.get(first)] : [];
    assert.fail('Unexpected SQL');
  };
}

test('OAuth accepts only the ChatGPT client and audience with S256, consumes codes, and rotates tokens', async () => {
  const secret = 'owner-credential-fixture';
  const query = fakeOAuthDatabase();
  const verifier = 'a'.repeat(50) + '~.';
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const params = new URLSearchParams({
    client_id: 'https://chatgpt.com/oauth/client.json',
    redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
    resource, response_type: 'code', scope: 'televoice offline_access',
    code_challenge_method: 'S256', code_challenge: challenge, owner_token: secret, state: 'example-state',
  });
  for (const [key, value] of [
    ['resource', issuer], ['redirect_uri', 'https://example.com'], ['owner_token', 'wrong'],
    ['code_challenge_method', 'plain'], ['scope', 'admin'], ['client_id', 'https://example.com/client'],
  ]) {
    const invalid = new URLSearchParams(params);
    invalid.set(key, value);
    assert.equal(await authorizeOwner(invalid, secret, query), null);
  }
  const redirect = new URL(await authorizeOwner(params, secret, query));
  assert.equal(redirect.searchParams.get('state'), 'example-state');
  assert.equal(redirect.searchParams.get('iss'), issuer);
  const tokenParams = new URLSearchParams({
    client_id: params.get('client_id'), redirect_uri: params.get('redirect_uri'), resource,
    grant_type: 'authorization_code', code: redirect.searchParams.get('code'), code_verifier: 'b'.repeat(50),
  });
  assert.deepEqual(await exchangeToken(tokenParams, secret, query), { error: 'invalid_grant' });
  tokenParams.set('code_verifier', verifier);
  const token = await exchangeToken(tokenParams, secret, query);
  assert.equal(token.token_type, 'Bearer');
  assert.deepEqual(await exchangeToken(tokenParams, secret, query), { error: 'invalid_grant' });
  assert.deepEqual(await authenticateMcp('Bearer ' + token.access_token, secret, query), { directSend: false });
  assert.equal(await authenticateMcp('Bearer ' + token.access_token, 'rotated-owner-key', query), null);
  assert.equal(await authenticateMcp('Bearer ' + secret, secret, query), null);
  tokenParams.set('grant_type', 'refresh_token');
  tokenParams.set('scope', deliveryScope);
  tokenParams.set('refresh_token', token.refresh_token);
  const refreshed = await exchangeToken(tokenParams, secret, query);
  assert.equal(await authenticateMcp('Bearer ' + token.access_token, secret, query), null);
  assert.deepEqual(await authenticateMcp('Bearer ' + refreshed.access_token, secret, query), { directSend: false });
  assert.deepEqual(await exchangeToken(tokenParams, secret, query), { error: 'invalid_grant' });

  params.set('scope', 'televoice ' + deliveryScope + ' offline_access');
  const directCode = new URL(await authorizeOwner(params, secret, query)).searchParams.get('code');
  tokenParams.set('grant_type', 'authorization_code');
  tokenParams.set('code', directCode);
  const directToken = await exchangeToken(tokenParams, secret, query);
  assert.ok(directToken.scope.split(' ').includes(deliveryScope));
  assert.deepEqual(await authenticateMcp('Bearer ' + directToken.access_token, secret, query), { directSend: true });
});

test('OAuth consent retains the same-origin browser POST and rejects other origins', async t => {
  const consent = {
    op: 'authorize',
    client_id: 'https://chatgpt.com/oauth/client.json',
    redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
    resource, response_type: 'code', code_challenge_method: 'S256', code_challenge: 'A'.repeat(43),
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    client_id: consent.client_id,
    redirect_uris: [consent.redirect_uri],
    token_endpoint_auth_methods_supported: ['none'],
  }));
  const previous = { OWNER_TOKEN: process.env.OWNER_TOKEN, DATABASE_URL: process.env.DATABASE_URL };
  Object.assign(process.env, { OWNER_TOKEN: 'test-owner-token', DATABASE_URL: 'postgresql://test:test@localhost/test' });
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const headers = {};
  const response = {
    setHeader(name, value) { headers[name] = value; },
    status(code) { return { send: () => code, json: () => code }; },
  };
  assert.equal(await oauthHandler({ method: 'GET', query: consent }, response), 200);
  assert.equal(headers['Referrer-Policy'], 'same-origin');
  for (const origin of ['null', 'https://example.com']) {
    assert.equal(await oauthHandler({
      method: 'POST', query: { op: 'authorize' }, body: consent,
      headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
    }, response), 403);
  }
});

test('MCP discloses only five OAuth-protected tools, rejects unauthenticated calls, and checks readiness', async () => {
  for (const authorized of [false, true]) {
    const deps = fakeVoiceServices();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '1.0.0' });
    const server = createMcpServer({ authorized, env, ...deps });
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map(tool => tool.name), [
        'televoice_readiness', 'televoice_generate_and_send', 'televoice_prepare', 'televoice_listen', 'televoice_send',
      ]);
      assert.ok(tools.every(tool => tool._meta.securitySchemes[0].type === 'oauth2'));
      assert.equal(tools.find(tool => tool.name === 'televoice_send').annotations.destructiveHint, true);
      const direct = tools.find(tool => tool.name === 'televoice_generate_and_send');
      assert.deepEqual(direct.annotations, {
        readOnlyHint: false, destructiveHint: true, openWorldHint: true, idempotentHint: true,
      });
      assert.deepEqual(direct._meta.securitySchemes[0].scopes, ['televoice', deliveryScope]);
      const result = await client.callTool({ name: 'televoice_readiness', arguments: {} });
      if (authorized) {
        assert.deepEqual(result.structuredContent, { postgres: true, functions: true });
        const denied = await client.callTool({ name: direct.name, arguments: base });
        assert.equal(denied.isError, true);
        assert.match(denied._meta['mcp/www_authenticate'][0], /insufficient_scope/);
      } else {
        assert.equal(result.isError, true);
        assert.match(result._meta['mcp/www_authenticate'][0], /resource_metadata=/);
        for (const name of ['televoice_generate_and_send', 'televoice_prepare', 'televoice_listen', 'televoice_send']) {
          assert.equal((await client.callTool({ name, arguments: base })).isError, true);
        }
      }
      assert.equal(deps.requests.length, 0);
      assert.equal(deps.sent, 0);
    } finally {
      await client.close();
      await server.close();
    }
  }
});

test('direct delivery verifies scope and recipient, generates once, and returns Telegram and cost receipts', async () => {
  const deps = fakeVoiceServices();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1.0.0' });
  const server = createMcpServer({ authorized: true, directSend: true, env, ...deps });
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const send = async args => (await client.callTool({
      name: 'televoice_generate_and_send', arguments: { ...base, language: 'ru', model: 'eleven_v4', ...args },
    })).structuredContent;
    assert.equal((await send({ recipientId: '333' })).state, 'approval_mismatch');
    assert.equal(deps.requests.length, 0);
    assert.equal(deps.sent, 0);
    await Promise.all([send(), send()]);
    assert.deepEqual(await send(), {
      state: 'delivered', messageId: 42, characterCost: '21', language: 'ru', id: base.id,
    });
    assert.equal((await send({ language: 'pl' })).state, 'approval_conflict');
    assert.equal((await send({ text: 'Different text' })).state, 'approval_conflict');
    assert.equal(deps.sent, 1);
    assert.deepEqual(deps.requests, [{ text: base.text, model_id: 'eleven_v4', language_code: 'ru' }]);
  } finally {
    await client.close();
    await server.close();
  }
});

test('supports stateless Streamable HTTP discovery', async () => {
  async function send(body) {
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const server = createMcpServer({ env });
    await server.connect(transport);
    try {
      const response = await transport.handleRequest(new Request(resource, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }),
      }));
      assert.equal(response.status, 200);
      return await response.json();
    } finally {
      await server.close();
    }
  }
  const initial = await send({ method: 'initialize', params: {
    protocolVersion: '2025-06-18', clientInfo: { name: 'test', version: '1.0.0' }, capabilities: {},
  } });
  assert.equal(initial.result.serverInfo.name, 'televoice');
  assert.equal((await send({ method: 'tools/list' })).result.tools.length, 5);
});
