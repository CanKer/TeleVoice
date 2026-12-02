import { neon } from '@neondatabase/serverless';
import { equal } from '../voice.js';
import { secretaryConfig, sendApprovedNote, sendNewNote, telegramCall } from '../secretary.js';
import { voiceRuntime } from '../voice-runtime.js';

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
    const payload = req.body ?? {};
    const deps = {
      query: (statement, params) => sql.query(statement, params, { fetchOptions: { signal: AbortSignal.timeout(8000) } }),
      telegram: (method, data) => telegramCall(scope.token, method, data),
    };
    const usesAudio = ['new', 'prepare', 'listen', 'send_prepared'].includes(payload.mode);
    if (payload.model !== undefined && (payload.model !== 'eleven_v4' ||
        !['prepare', 'listen', 'send_prepared'].includes(payload.mode)))
      return res.status(400).json({ error: 'preview_model' });
    const runtime = usesAudio ? voiceRuntime(env, {
      robust: payload.mode === 'prepare', model: payload.model,
    }) : null;
    if (usesAudio && !runtime) return res.status(503).json({ state: 'disabled' });
    const result = runtime
      ? await sendNewNote(payload, scope, { ...deps, runtime })
      : await sendApprovedNote(payload, scope, deps);
    if (result.audio) {
      res.setHeader('Content-Type', 'audio/mpeg');
      return res.status(200).send(result.audio);
    }
    return res.status(['approval_mismatch', 'approval_conflict'].includes(result.state) ? 409 : 200).json(result);
  } catch {
    return res.status(503).json({ error: 'service_unavailable' });
  }
}
