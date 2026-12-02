import { createHash, timingSafeEqual } from 'node:crypto';

export function equal(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || !right) return false;
  const digest = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(left), digest(right));
}

export function voiceDigest(text, approvalScope) {
  const material = approvalScope ? JSON.stringify([approvalScope, text]) : text;
  return createHash('sha256').update(material).digest('hex');
}

export async function deliver(
  { id, text, approvalScope, prepareOnly = false, existingOnly = false },
  { query, synthesize, send, encrypt, decrypt },
) {
  const digest = voiceDigest(text, approvalScope);
  const [claim] = existingOnly ? [] : await query(
    "INSERT INTO voice_receipt(id,digest,state) VALUES ($1,$2,'generating') ON CONFLICT DO NOTHING RETURNING id",
    [id, digest],
  );
  if (claim) {
    try {
      const { audio, requestId, cost } = await synthesize(text);
      await query(
        "UPDATE voice_receipt SET state='ready',audio=$2,expires_at=now()+interval '15 minutes',provider_request_id=$3,character_cost=$4 WHERE id=$1",
        [id, encrypt(audio), requestId, cost],
      );
    } catch {
      await query("UPDATE voice_receipt SET state='generation_unknown' WHERE id=$1 AND state='generating'", [id]);
    }
  }
  const [receipt] = prepareOnly ? [] : await query(
    "UPDATE voice_receipt SET state='sending' WHERE id=$1 AND digest=$2 AND state='ready' AND expires_at>now() RETURNING audio",
    [id, digest],
  );
  if (receipt) {
    try {
      const result = await send(decrypt(receipt.audio));
      if (result.rejected) {
        await query("UPDATE voice_receipt SET state='ready' WHERE id=$1", [id]);
        return { state: 'delivery_rejected', reason: result.reason };
      }
      await query(
        "UPDATE voice_receipt SET state='delivered',message_id=$2,file_id=$3,audio=NULL,expires_at=NULL WHERE id=$1",
        [id, result.messageId, result.fileId],
      );
    } catch {
      await query("UPDATE voice_receipt SET state='delivery_unknown',audio=NULL,expires_at=NULL WHERE id=$1 AND state='sending'", [id]);
    }
  }
  const [current] = await query(
    "SELECT digest,CASE WHEN state='ready' AND expires_at<=now() THEN 'audio_expired' ELSE state END AS state,message_id,character_cost FROM voice_receipt WHERE id=$1",
    [id],
  );
  if (!current) return { state: 'preview_unavailable' };
  if (current.digest !== digest) return { state: 'approval_conflict' };
  return { state: current.state, messageId: current.message_id, characterCost: current.character_cost };
}
