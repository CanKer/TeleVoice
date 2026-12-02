import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deliver, equal } from './voice.js';
import voice from './api/voice.js';
import telegram from './api/telegram.js';

const approved = { id: 'bdb9f2d7-4f3a-41a2-a5a1-d4c5d3f1ba49', text: 'Dzień dobry.' };

function fixture({ rejectDelivery = false, failGeneration = false, unknownDelivery = false } = {}) {
  let row;
  let generations = 0;
  let sends = 0;
  return {
    get generations() { return generations; },
    get sends() { return sends; },
    async query(sql, [id, ...params]) {
      if (sql.startsWith('INSERT')) {
        if (row) return [];
        row = { id, digest: params[0], state: 'generating' };
        return [row];
      }
      if (sql.startsWith('SELECT')) return [row];
      if (sql.includes("SET state='sending'")) {
        if (row.digest !== params[0] || row.state !== 'ready') return [];
        row.state = 'sending';
        return [{ audio: row.audio }];
      }
      const [, state] = sql.match(/SET state='([^']+)'/);
      row.state = state;
      if (sql.includes('audio=$2')) [row.audio, row.requestId, row.character_cost] = params;
      if (state === 'delivered') row.message_id = params[0];
      return [];
    },
    encrypt: audio => audio.toString('base64'),
    decrypt: audio => Buffer.from(audio, 'base64'),
    async synthesize() {
      generations++;
      if (failGeneration) throw new Error('timeout');
      return { audio: Buffer.from('mp3'), requestId: 'test-provider', cost: '12' };
    },
    async send(audio) {
      assert.equal(audio.toString(), 'mp3');
      sends++;
      if (unknownDelivery) throw new Error('timeout');
      if (rejectDelivery && sends === 1) return { rejected: true };
      return { messageId: 5, fileId: 'test-voice' };
    },
  };
}

test('parallel approvals generate once and a changed payload cannot reuse the approval', async () => {
  const deps = fixture();
  await Promise.all([deliver(approved, deps), deliver(approved, deps)]);
  const receipt = await deliver(approved, deps);
  assert.deepEqual(receipt, { state: 'delivered', messageId: 5, characterCost: '12' });
  assert.deepEqual(await deliver({ ...approved, text: 'Inny tekst.' }, deps), { state: 'approval_conflict' });
  assert.equal(deps.generations, 1);
  assert.equal(deps.sends, 1);
});

test('a rejected delivery retries the same audio', async () => {
  const deps = fixture({ rejectDelivery: true });
  assert.equal((await deliver(approved, deps)).state, 'delivery_rejected');
  assert.equal((await deliver(approved, deps)).state, 'delivered');
  assert.equal(deps.generations, 1);
  assert.equal(deps.sends, 2);
});

test('ambiguous outcomes do not repeat external effects', async () => {
  for (const [options, state, sends] of [
    [{ failGeneration: true }, 'generation_unknown', 0],
    [{ unknownDelivery: true }, 'delivery_unknown', 1],
  ]) {
    const deps = fixture(options);
    assert.equal((await deliver(approved, deps)).state, state);
    assert.equal((await deliver(approved, deps)).state, state);
    assert.equal(deps.generations, 1);
    assert.equal(deps.sends, sends);
  }
});

test('voice and webhook reject missing credentials', async () => {
  assert.equal(equal('', ''), false);
  const response = {
    setHeader() {},
    status(code) { return { json: () => code, end: () => code }; },
  };
  const request = { method: 'POST', headers: {}, body: approved };
  assert.equal(await voice(request, response), 401);
  assert.equal(await telegram(request, response), 401);
});
