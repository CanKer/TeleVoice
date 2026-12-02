import { equal } from '../voice.js';
import { secretaryRequest } from '../server.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const env = process.env;
  if (!equal(req.headers.authorization, env.OWNER_TOKEN && `Bearer ${env.OWNER_TOKEN}`))
    return res.status(401).json({ error: 'authorization' });
  try {
    const result = await secretaryRequest(req.body ?? {}, env);
    if (result.audio) {
      res.setHeader('Content-Type', 'audio/mpeg');
      return res.status(200).send(result.audio);
    }
    if (result.error) return res.status(400).json(result);
    if (result.state === 'disabled') return res.status(503).json(result);
    return res.status(['approval_mismatch', 'approval_conflict'].includes(result.state) ? 409 : 200).json(result);
  } catch {
    return res.status(503).json({ error: 'service_unavailable' });
  }
}
