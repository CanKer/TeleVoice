import { equal } from '../voice.js';
import { readinessStatus } from '../server.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'method' });
  const { OWNER_TOKEN } = process.env;
  if (!equal(req.headers.authorization, OWNER_TOKEN && `Bearer ${OWNER_TOKEN}`)) {
    return res.status(401).json({ error: 'authorization' });
  }
  const status = await readinessStatus(process.env);
  return res.status(status.postgres && status.functions ? 200 : 503).json(status);
}
