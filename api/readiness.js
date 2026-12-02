import { neon } from '@neondatabase/serverless';
import { equal } from '../voice.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'method' });
  const { OWNER_TOKEN, DATABASE_URL, NEON_BRANCH_ID, NEON_FUNCTION_HOST_SUFFIX } = process.env;
  if (!equal(req.headers.authorization, OWNER_TOKEN && `Bearer ${OWNER_TOKEN}`)) {
    return res.status(401).json({ error: 'authorization' });
  }
  const [postgres, functions] = await Promise.allSettled([
    checkPostgres(DATABASE_URL),
    checkFunctions(NEON_BRANCH_ID, NEON_FUNCTION_HOST_SUFFIX),
  ]);
  const status = {
    postgres: postgres.status === 'fulfilled' && postgres.value,
    functions: functions.status === 'fulfilled' && functions.value,
  };
  return res.status(status.postgres && status.functions ? 200 : 503).json(status);
}

async function checkPostgres(connection) {
  const sql = neon(connection);
  const [row] = await sql.query(
    "SELECT to_regclass('public.voice_receipt') IS NOT NULL AS ready",
    [],
    { fetchOptions: { signal: AbortSignal.timeout(8000) } },
  );
  return row?.ready === true;
}

async function checkFunctions(branchId, suffix) {
  if (!/^br-[a-z0-9-]+$/.test(branchId ?? '') ||
      !/^\.compute\.[a-z0-9.-]+\.neon\.tech$/.test(suffix ?? '')) return false;
  const response = await fetch(`https://${branchId}-hello${suffix}/`, {
    signal: AbortSignal.timeout(8000),
    redirect: 'error',
  });
  return response.ok && (await response.text()) === 'Hello from Neon Functions';
}
