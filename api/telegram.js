import { equal } from '../voice.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).end();
  if (!equal(req.headers['x-telegram-bot-api-secret-token'], process.env.TELEGRAM_WEBHOOK_SECRET)) {
    return res.status(401).end();
  }
  const { update_id: updateId, message } = req.body ?? {};
  if (!Number.isSafeInteger(updateId) || message?.chat?.type !== 'private' ||
      String(message.chat.id) !== process.env.TELEGRAM_OWNER_CHAT_ID ||
      String(message.from?.id) !== process.env.TELEGRAM_OWNER_CHAT_ID) return res.status(204).end();
  // The bridge is outbound-only. Acknowledge owner updates without side effects.
  return res.status(204).end();
}
