import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { equal, deliver } from '../voice.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const env = process.env;
  if (!equal(req.headers.authorization, env.OWNER_TOKEN && `Bearer ${env.OWNER_TOKEN}`)) {
    return res.status(401).json({ error: 'authorization' });
  }
  const { id, text } = req.body ?? {};
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ||
      typeof text !== 'string' || !text.trim() || [...text].length > 1000) {
    return res.status(400).json({ error: 'approval_payload' });
  }
  try {
    const key = Buffer.from(env.AUDIO_KEY ?? '', 'base64');
    if (key.length !== 32 || !env.ELEVENLABS_API_KEY || !env.ELEVENLABS_VOICE_ID ||
        !env.TELEGRAM_BOT_TOKEN || !/^[1-9]\d*$/.test(env.TELEGRAM_OWNER_CHAT_ID ?? '')) {
      return res.status(503).json({ error: 'configuration' });
    }
    const sql = neon(env.DATABASE_URL);
    const query = (statement, params) => sql.query(statement, params, { fetchOptions: { signal: AbortSignal.timeout(8000) } });
    await query('UPDATE voice_receipt SET audio=NULL WHERE expires_at<=now() AND audio IS NOT NULL', []);
    const result = await deliver({ id, text }, {
      query,
      encrypt(audio) {
        const nonce = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, nonce);
        const bytes = Buffer.concat([cipher.update(audio), cipher.final()]);
        return Buffer.concat([nonce, cipher.getAuthTag(), bytes]).toString('base64');
      },
      decrypt(value) {
        const bytes = Buffer.from(value, 'base64');
        const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
        cipher.setAuthTag(bytes.subarray(12, 28));
        return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
      },
      async synthesize(approvedText) {
        const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(env.ELEVENLABS_VOICE_ID)}?output_format=mp3_44100_128`, {
          method: 'POST',
          headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: approvedText, model_id: 'eleven_v3', language_code: 'pl' }),
          signal: AbortSignal.timeout(25000),
        });
        if (!response.ok) throw new Error('synthesis_failed');
        const audio = Buffer.from(await response.arrayBuffer());
        if (!audio.length || audio.length > 4_000_000) throw new Error('audio_size');
        return { audio, requestId: response.headers.get('request-id'), cost: response.headers.get('x-character-count') };
      },
      async send(audio) {
        const form = new FormData();
        form.set('chat_id', env.TELEGRAM_OWNER_CHAT_ID);
        form.set('voice', new Blob([audio], { type: 'audio/mpeg' }), 'voice.mp3');
        const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendVoice`, {
          method: 'POST', body: form, signal: AbortSignal.timeout(12000),
        });
        const result = await response.json();
        if (result.ok === false && response.status >= 400 && response.status < 500) {
          const reason = typeof result.description === 'string'
            ? result.description.replaceAll(env.TELEGRAM_BOT_TOKEN, '[redacted]')
              .replaceAll(env.TELEGRAM_OWNER_CHAT_ID, '[redacted]').slice(0, 180)
            : undefined;
          return { rejected: true, reason };
        }
        if (!response.ok || !result.ok || !result.result?.voice?.file_id) throw new Error('delivery_unknown');
        return { messageId: result.result.message_id, fileId: result.result.voice.file_id };
      },
    });
    return res.status(result.state === 'approval_conflict' ? 409 : 200).json(result);
  } catch {
    return res.status(503).json({ error: 'service_unavailable', retryWithSameId: true });
  }
}
