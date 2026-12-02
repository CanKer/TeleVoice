import { neon } from '@neondatabase/serverless';
import { equal } from '../voice.js';
import { admitBusinessUpdate, connectionEnabled, secretaryConfig, telegramCall } from '../secretary.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).end();
  const env = process.env;
  if (!equal(req.headers['x-telegram-bot-api-secret-token'], env.TELEGRAM_WEBHOOK_SECRET))
    return res.status(401).end();
  const scope = secretaryConfig(env);
  if (!scope || !env.DATABASE_URL) return res.status(503).end();
  try {
    const sql = neon(env.DATABASE_URL);
    await admitBusinessUpdate(req.body, scope, (statement, params) =>
      sql.query(statement, params, { fetchOptions: { signal: AbortSignal.timeout(8000) } }),
    Math.floor(Date.now() / 1000), async id => {
      const { data } = await telegramCall(scope.token, 'getBusinessConnection', { business_connection_id: id });
      return data?.ok === true && connectionEnabled(data.result, scope.owner, id);
    });
    return res.status(204).end();
  } catch {
    return res.status(503).end();
  }
}
