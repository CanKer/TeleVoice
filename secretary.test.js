import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { admitBusinessUpdate, sendApprovedNote, sendNewNote } from './secretary.js';
import secretary from './api/secretary.js';

const now = 1700000000;
const scope = { owner: '111', peer: '222', source: 'fixture-note' };
const input = { text: 'Texto aprobado', recipientId: '222' };
const businessConnection = {
  id: 'connection', user: { id: 111 }, user_chat_id: 111, is_enabled: true,
  rights: { can_reply: true },
};
const expectedDigest = createHash('sha256').update(input.text).digest('hex');

function fixture({ hasIncoming = true, connection = businessConnection, unknown = false, sender = 111 } = {}) {
  let receipt;
  let calls = 0;
  return {
    get calls() { return calls; },
    async query(sql, args) {
      if (sql.includes('FROM voice_receipt')) return args[1] === expectedDigest ? [{ file_id: 'existing-file' }] : [];
      if (sql.startsWith('SELECT state')) return receipt ? [receipt] : [];
      if (sql.includes('SELECT connection_id')) return hasIncoming ? [{ connection_id: 'connection' }] : [];
      if (sql.startsWith('INSERT INTO secretary_delivery')) {
        if (receipt) return [];
        receipt = { state: 'sending' };
        return [{ source_id: scope.source }];
      }
      if (sql.startsWith('UPDATE secretary_delivery')) {
        receipt = { state: args[3], messageId: args[4] };
        return [];
      }
      throw new Error('Unexpected query');
    },
    async telegram(method, params) {
      if (method === 'getBusinessConnection') return { data: { ok: true, result: connection } };
      assert.equal(method, 'sendVoice');
      calls++;
      assert.deepEqual(params, { business_connection_id: 'connection', chat_id: '222', voice: 'existing-file' });
      if (unknown) throw new Error('timeout');
      return { data: { ok: true, result: {
        voice: { file_id: 'existing-file' }, message_id: 10, business_connection_id: 'connection',
        chat: { type: 'private', id: 222 }, from: { id: sender },
      } } };
    },
  };
}

test('sends the original native voice once under concurrent approvals', async () => {
  const deps = fixture();
  await Promise.all([sendApprovedNote(input, scope, deps), sendApprovedNote(input, scope, deps)]);
  assert.deepEqual(await sendApprovedNote(input, scope, deps), { state: 'sent', messageId: 10 });
  assert.equal(deps.calls, 1);
});

test('refuses changed text and destination, missing incoming messages and another account', async () => {
  const deps = fixture();
  assert.equal((await sendApprovedNote({ ...input, recipientId: '333' }, scope, deps)).state, 'approval_mismatch');
  assert.equal((await sendApprovedNote({ ...input, text: input.text + '!' }, scope, deps)).state, 'approval_mismatch');
  assert.equal(deps.calls, 0);
  const noIncoming = fixture({ hasIncoming: false });
  assert.equal((await sendApprovedNote(input, scope, noIncoming)).state, 'awaiting_recent_message');
  assert.equal(noIncoming.calls, 0);
  const wrongOwner = fixture({ connection: { ...businessConnection, user: { id: 333 } } });
  assert.equal((await sendApprovedNote(input, scope, wrongOwner)).state, 'connection_unavailable');
  assert.equal(wrongOwner.calls, 0);
});

test('does not retry an ambiguous send or confirm a different sender', async () => {
  for (const options of [{ unknown: true }, { sender: 777 }]) {
    const deps = fixture(options);
    assert.equal((await sendApprovedNote(input, scope, deps)).state, 'unknown');
    assert.equal((await sendApprovedNote(input, scope, deps)).state, 'unknown');
    assert.equal(deps.calls, 1);
  }
});

test('admits only recent private messages from the allowed peer with an authorized connection', async () => {
  const row = {
    update_id: 7, business_message: {
      chat: { type: 'private', id: 222 }, from: { id: 222, is_bot: false },
      business_connection_id: 'connection', message_id: 9, date: now, text: 'never persisted',
    },
  };
  const calls = [];
  const query = async (_statement, params) => { calls.push(params); return []; };
  for (const changed of [{ date: now - 86400 }, { chat: { type: 'private', id: 333 } }, { from: { id: 111, is_bot: false } }]) {
    await admitBusinessUpdate({ ...row, business_message: { ...row.business_message, ...changed } }, scope, query, now, async () => true);
  }
  assert.deepEqual(calls, []);
  await admitBusinessUpdate(row, scope, query, now, async id => id === 'connection');
  assert.deepEqual(calls, [['111', '222', 'connection', now], ['111', '222', 'connection', 7, now]]);
});

test('secretary API requires the owner credential', async () => {
  const res = { setHeader() {}, status(code) { return { json: () => code }; } };
  assert.equal(await secretary({ method: 'POST', headers: {}, body: input }, res), 401);
});

function newNoteFixture({ revoke = false, recent = true } = {}) {
  let row;
  let checks = 0;
  let generated = 0;
  let sent = 0;
  return {
    get generated() { return generated; },
    get sent() { return sent; },
    async query(sql, args = []) {
      if (sql.includes('SELECT connection_id')) return recent ? [{ connection_id: 'connection' }] : [];
      if (sql.startsWith('UPDATE voice_receipt SET audio=NULL')) return [];
      if (sql.startsWith('INSERT INTO voice_receipt')) {
        if (row) return [];
        row = { id: args[0], digest: args[1], state: 'generating' };
        return [{ id: row.id }];
      }
      if (sql.startsWith('SELECT digest')) return row ? [row] : [];
      if (sql.startsWith('SELECT audio')) return row?.digest === args[1] && row.state === 'ready' ? [row] : [];
      if (sql.includes("SET state='sending'")) {
        if (!row || row.digest !== args[1] || row.state !== 'ready') return [];
        row.state = 'sending';
        return [{ audio: row.audio }];
      }
      row.state = sql.match(/SET state='([^']+)'/)[1];
      if (sql.includes('audio=$2')) [row.audio, row.requestId, row.character_cost] = args.slice(1);
      if (row.state === 'delivered') row.message_id = args[1];
      return [];
    },
    async telegram(method, params) {
      if (method === 'getBusinessConnection') {
        checks++;
        return { data: { ok: !(revoke && checks > 1), result: businessConnection } };
      }
      assert.equal(method, 'sendVoice');
      sent++;
      assert.equal(params.get('business_connection_id'), 'connection');
      assert.equal(params.get('chat_id'), '222');
      assert.equal(await params.get('voice').text(), 'audio');
      return { data: { ok: true, result: {
        voice: { file_id: 'generated-file' }, message_id: 11, business_connection_id: 'connection',
        chat: { type: 'private', id: 222 }, from: { id: 111 },
      } } };
    },
    runtime: {
      encrypt: audio => audio.toString('base64'),
      decrypt: value => Buffer.from(value, 'base64'),
      async synthesize(text) {
        generated++;
        assert.equal(text, input.text);
        return { audio: Buffer.from('audio'), requestId: 'fixture', cost: '10' };
      },
    },
  };
}

const newNote = { ...input, id: 'ea4365cc-137a-41aa-b7cf-43273490f004' };

test('generates the exact approved text once and verifies account delivery across retries', async () => {
  const deps = newNoteFixture();
  await Promise.all([sendNewNote(newNote, scope, deps), sendNewNote(newNote, scope, deps)]);
  assert.deepEqual(await sendNewNote(newNote, scope, deps), { state: 'delivered', messageId: 11, characterCost: '10' });
  assert.equal(deps.generated, 1);
  assert.equal(deps.sent, 1);
});

test('checks scope before synthesis and blocks sending when permission is lost', async () => {
  const stale = newNoteFixture({ recent: false });
  assert.equal((await sendNewNote(newNote, scope, stale)).state, 'awaiting_recent_message');
  assert.equal(stale.generated, 0);
  const revoked = newNoteFixture({ revoke: true });
  assert.equal((await sendNewNote(newNote, scope, revoked)).state, 'delivery_rejected');
  assert.equal(revoked.generated, 1);
  assert.equal(revoked.sent, 0);
});

test('prepares a private take and sends the same audio only on a separate approval', async () => {
  const deps = newNoteFixture();
  const phase = mode => sendNewNote({ ...newNote, mode }, scope, deps);
  assert.equal((await phase('send_prepared')).state, 'preview_unavailable');
  assert.equal(deps.generated, 0);
  assert.equal((await phase('prepare')).state, 'ready');
  assert.equal((await phase('prepare')).state, 'ready');
  assert.equal(deps.generated, 1);
  assert.equal(deps.sent, 0);
  assert.equal((await phase('listen')).audio.toString(), 'audio');
  assert.equal((await sendNewNote({ ...newNote, text: input.text + '!', mode: 'listen' }, scope, deps)).state, 'preview_unavailable');
  assert.equal((await phase('send_prepared')).state, 'delivered');
  assert.equal((await phase('send_prepared')).state, 'delivered');
  assert.equal(deps.generated, 1);
  assert.equal(deps.sent, 1);
});

test('keeps an Eleven v4 preview distinct from the default model', async () => {
  const deps = newNoteFixture();
  const preview = { ...newNote, mode: 'prepare', model: 'eleven_v4' };
  assert.equal((await sendNewNote(preview, scope, deps)).state, 'ready');
  assert.equal((await sendNewNote({ ...preview, mode: 'listen', model: undefined }, scope, deps)).state, 'preview_unavailable');
  assert.equal((await sendNewNote({ ...preview, mode: 'listen' }, scope, deps)).audio.toString(), 'audio');
  assert.equal(deps.generated, 1);
  assert.equal(deps.sent, 0);
});
