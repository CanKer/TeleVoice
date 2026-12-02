import { neon } from '@neondatabase/serverless';
import { equal } from '../voice.js';
import { secretaryConfig, sendApprovedNote, telegramCall } from '../secretary.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const env = process.env;
  if (!equal(req.headers.authorization, env.OWNER_TOKEN && `Bearer ${env.OWNER_TOKEN}`))
    return res.status(401).json({ error: 'authorization' });
  const scope = secretaryConfig(env);
  if (!scope || !env.DATABASE_URL) return res.status(503).json({ state: 'disabled' });
  try {
    const sql = neon(env.DATABASE_URL);
    const result = await sendApprovedNote(req.body ?? {}, scope, {
      query: (statement, params) => sql.query(statement, params, { fetchOptions: { signal: AbortSignal.timeout(8000) } }),
      telegram: (method, payload) => telegramCall(scope.token, method, payload),
    });
    return res.status(result.state === 'approval_mismatch' ? 409 : 200).json(result);
  } catch {
    return res.status(503).json({ error: 'service_unavailable' });
  }
}
