import { createHash } from 'node:crypto';
import { deliver, voiceDigest } from './voice.js';

const chatId = /^[1-9]\d{0,15}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function secretaryConfig(env) {
  const owner = env.SECRETARY_OWNER_ID;
  const peer = env.SECRETARY_PEER_ID;
  const source = env.SECRETARY_SOURCE_RECEIPT_ID;
  if (!chatId.test(owner ?? '') || !chatId.test(peer ?? '') || owner === peer ||
      !uuid.test(source ?? '') || !env.TELEGRAM_BOT_TOKEN) return null;
  return { owner, peer, source, token: env.TELEGRAM_BOT_TOKEN };
}

export function connectionEnabled(connection, owner, connectionId) {
  return connection?.id === connectionId && connection.is_enabled === true &&
    connection.rights?.can_reply === true && String(connection.user?.id) === owner &&
    String(connection.user_chat_id) === owner;
}

export async function telegramCall(token, method, payload, request = fetch) {
  const multipart = payload instanceof FormData;
  const response = await request(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    ...(multipart ? {} : { headers: { 'Content-Type': 'application/json' } }),
    body: multipart ? payload : JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  return { status: response.status, data: await response.json() };
}

export async function admitBusinessUpdate(update, scope, query, now, getConnection) {
  if (!Number.isSafeInteger(update?.update_id) || update.update_id < 0) return;
  const { owner, peer } = scope;
  const connection = update.business_connection;
  if (connection) {
    if (typeof connection.id !== 'string' || !connection.id || connection.id.length > 256 ||
        String(connection.user?.id) !== owner || String(connection.user_chat_id) !== owner) return;
    await query(
      `INSERT INTO secretary_binding(owner_id, peer_id, connection_id, enabled, connection_update)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (owner_id,peer_id) DO UPDATE SET
         connection_id=EXCLUDED.connection_id, enabled=EXCLUDED.enabled,
         connection_update=EXCLUDED.connection_update,
         last_incoming_at=CASE WHEN secretary_binding.connection_id=EXCLUDED.connection_id
           AND secretary_binding.enabled AND EXCLUDED.enabled THEN secretary_binding.last_incoming_at END
       WHERE secretary_binding.connection_update < EXCLUDED.connection_update
         AND (EXCLUDED.enabled OR secretary_binding.connection_id=EXCLUDED.connection_id)`,
      [owner, peer, connection.id, connectionEnabled(connection, owner, connection.id), update.update_id],
    );
    return;
  }
  const message = update.business_message;
  if (message?.chat?.type !== 'private' || String(message.chat.id) !== peer ||
      String(message.from?.id) !== peer || message.from?.is_bot !== false ||
      message.sender_business_bot || message.is_from_offline ||
      !Number.isSafeInteger(message.message_id) || message.message_id <= 0 ||
      !Number.isSafeInteger(message.date) || message.date > now + 30 ||
      message.date <= now - 86400 || typeof message.business_connection_id !== 'string' ||
      !message.business_connection_id || message.business_connection_id.length > 256) return;

  const connectionId = message.business_connection_id;
  let [updated] = await query(
    `UPDATE secretary_binding SET last_incoming_at=GREATEST(last_incoming_at,$4::bigint)
     WHERE owner_id=$1 AND peer_id=$2 AND connection_id=$3 AND enabled RETURNING owner_id`,
    [owner, peer, connectionId, message.date],
  );
  if (updated) return;

  // An already connected account may not emit a new connection event after webhook migration.
  // Bootstrap only after Telegram verifies the exact active connection belongs to this owner.
  if (!(await getConnection(connectionId))) return;
  await query(
    `INSERT INTO secretary_binding(owner_id,peer_id,connection_id,enabled,connection_update,last_incoming_at)
     VALUES ($1,$2,$3,true,$4,$5)
     ON CONFLICT (owner_id,peer_id) DO UPDATE SET
       connection_id=EXCLUDED.connection_id, enabled=true, connection_update=EXCLUDED.connection_update,
       last_incoming_at=EXCLUDED.last_incoming_at
     WHERE secretary_binding.connection_update < EXCLUDED.connection_update`,
    [owner, peer, connectionId, update.update_id, message.date],
  );
}

async function replyPermission({ owner, peer }, { query, telegram }) {
  const [binding] = await query(
    `SELECT connection_id FROM secretary_binding
     WHERE owner_id=$1 AND peer_id=$2 AND enabled
       AND last_incoming_at > EXTRACT(EPOCH FROM now()) - 86400`,
    [owner, peer],
  );
  if (!binding) return { state: 'awaiting_recent_message' };
  const connectionId = binding.connection_id;
  const connection = await telegram('getBusinessConnection', { business_connection_id: connectionId });
  if (connection.data?.ok !== true || !connectionEnabled(connection.data.result, owner, connectionId))
    return { state: 'connection_unavailable' };

  return { connectionId };
}

function verifiedVoice(sent, { owner, peer }, connectionId) {
  const result = sent.data?.result;
  if (sent.data?.ok === true && typeof result?.voice?.file_id === 'string' && result.voice.file_id &&
      Number.isSafeInteger(result.message_id) && result.message_id > 0 &&
      result.business_connection_id === connectionId && result.chat?.type === 'private' &&
      String(result.chat.id) === peer && String(result.from?.id) === owner) {
    return { messageId: result.message_id, fileId: result.voice.file_id };
  }
}

export function supportedLanguage(language) {
  return language === 'pl' || language === 'ru';
}

export async function sendNewNote({ id, recipientId, text, mode = 'new', model, language = 'pl' }, scope, deps) {
  if (!supportedLanguage(language)) return { state: 'unsupported_language' };
  if (recipientId !== scope.peer || typeof id !== 'string' || !uuid.test(id) ||
      typeof text !== 'string' || !text.trim() || [...text].length > 1000)
    return { state: 'approval_mismatch' };

  const permission = await replyPermission(scope, deps);
  if (!permission.connectionId) return permission;
  const { connectionId } = permission;
  const { query, telegram, runtime } = deps;
  const approvalScope = ['secretary', scope.owner, scope.peer, connectionId];
  if (mode !== 'new') approvalScope.push('preview');
  if (model === 'eleven_v4') approvalScope.push(model);
  // Polish receipts from before language selection already used this digest.
  if (language !== 'pl') approvalScope.push(language);
  if (mode === 'listen') {
    const [preview] = await query(
      "SELECT audio FROM voice_receipt WHERE id=$1 AND digest=$2 AND language=$3 AND state='ready' AND expires_at>now()",
      [id, voiceDigest(text, approvalScope), language],
    );
    return preview?.audio ? { audio: runtime.decrypt(preview.audio) } : { state: 'preview_unavailable' };
  }
  if (mode === 'approve_prepared') {
    const [approved] = await query(
      `UPDATE voice_receipt SET mcp_approved=true
       WHERE id=$1 AND digest=$2 AND language=$3 AND state='ready' AND expires_at>now() AND audio IS NOT NULL
       RETURNING id`,
      [id, voiceDigest(text, approvalScope), language],
    );
    return { state: approved ? 'approved' : 'preview_unavailable' };
  }
  await query('UPDATE voice_receipt SET audio=NULL WHERE expires_at<=now() AND audio IS NOT NULL', []);

  return deliver({
    id,
    text,
    approvalScope,
    language,
    prepareOnly: mode === 'prepare',
    existingOnly: mode === 'send_prepared',
    requireApproval: deps.requireApproval === true,
  }, {
    ...runtime,
    query,
    async send(audio) {
      const rechecked = await replyPermission(scope, deps).catch(() => ({}));
      if (rechecked.connectionId !== connectionId) return { rejected: true, reason: 'connection_unavailable' };

      const form = new FormData();
      form.set('business_connection_id', connectionId);
      form.set('chat_id', scope.peer);
      form.set('voice', new Blob([audio], { type: 'audio/mpeg' }), 'voice.mp3');
      const sent = await telegram('sendVoice', form);
      if (sent.data?.ok === false && sent.status >= 400 && sent.status < 500)
        return { rejected: true, reason: 'telegram_rejected' };
      const result = verifiedVoice(sent, scope, connectionId);
      if (!result) throw new Error('delivery_unknown');
      return result;
    },
  });
}

export async function sendApprovedNote({ recipientId, text }, scope, { query, telegram }) {
  const { owner, peer, source } = scope;
  if (recipientId !== peer || typeof text !== 'string' || !text.trim() || text.length > 2000)
    return { state: 'approval_mismatch' };
  const digest = createHash('sha256').update(text).digest('hex');
  const key = [source, owner, peer];
  const [note] = await query(
    "SELECT file_id FROM voice_receipt WHERE id=$1 AND digest=$2 AND state='delivered'",
    [source, digest],
  );
  if (typeof note?.file_id !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/.test(note.file_id))
    return { state: 'approval_mismatch' };
  const receipt = async () => (await query(
    'SELECT state,message_id AS "messageId" FROM secretary_delivery WHERE source_id=$1 AND owner_id=$2 AND peer_id=$3',
    key,
  ))[0];
  const previous = await receipt();
  if (previous) return previous;

  const permission = await replyPermission(scope, { query, telegram });
  if (!permission.connectionId) return permission;
  const { connectionId } = permission;

  // Recheck the binding and the reply window atomically with the claim.
  const [claim] = await query(
    `INSERT INTO secretary_delivery(source_id,owner_id,peer_id,connection_id,state)
     SELECT $1,owner_id,peer_id,connection_id,'sending' FROM secretary_binding
     WHERE owner_id=$2 AND peer_id=$3 AND connection_id=$4 AND enabled
       AND last_incoming_at > EXTRACT(EPOCH FROM now()) - 86400
     ON CONFLICT DO NOTHING RETURNING source_id`,
    [...key, connectionId],
  );
  if (!claim) return (await receipt()) ?? { state: 'connection_unavailable' };

  let state = 'unknown';
  let messageId = null;
  try {
    const sent = await telegram('sendVoice', {
      business_connection_id: connectionId, chat_id: peer, voice: note.file_id,
    });
    const result = verifiedVoice(sent, scope, connectionId);
    if (result) {
      state = 'sent';
      messageId = result.messageId;
    } else if (sent.data?.ok === false && sent.status >= 400 && sent.status < 500) {
      state = 'rejected';
    }
  } catch {
    // A lost acknowledgement cannot safely be retried.
  }
  await query(
    "UPDATE secretary_delivery SET state=$4,message_id=$5 WHERE source_id=$1 AND owner_id=$2 AND peer_id=$3 AND state='sending'",
    [...key, state, messageId],
  );
  return { state, messageId };
}
