import { neon } from '@neondatabase/serverless';
import { secretaryConfig, sendApprovedNote, sendNewNote, supportedLanguage, telegramCall } from './secretary.js';
import { voiceRuntime } from './voice-runtime.js';

export function database(env) {
  const sql = neon(env.DATABASE_URL);
  return (statement, params = []) => sql.query(statement, params, {
    fetchOptions: { signal: AbortSignal.timeout(8000) },
  });
}

export async function secretaryRequest(payload, env, {
  query, request = fetch, requireApproval = false, allowDirectModel = false,
} = {}) {
  const scope = secretaryConfig(env);
  if (!scope || !env.DATABASE_URL) return { state: 'disabled' };
  const { mode, model, language = 'pl' } = payload;
  if (!supportedLanguage(language)) return { error: 'unsupported_language' };
  const preview = ['prepare', 'listen', 'approve_prepared', 'send_prepared'].includes(mode);
  if (model !== undefined && (model !== 'eleven_v4' || !(preview || (mode === 'new' && allowDirectModel))))
    return { error: 'preview_model' };
  const deps = {
    query: query ?? database(env),
    telegram: (method, data) => telegramCall(scope.token, method, data, request),
    requireApproval,
  };
  if (!(preview || mode === 'new')) {
    if (language !== 'pl') return { error: 'unsupported_language' };
    return sendApprovedNote(payload, scope, deps);
  }
  const runtime = voiceRuntime(env, {
    robust: mode === 'prepare' && language === 'pl', model, language, request,
  });
  if (!runtime) return { state: 'disabled' };
  const result = await sendNewNote({ ...payload, language }, scope, { ...deps, runtime });
  return ['ready', 'approved', 'delivered'].includes(result.state) ? { ...result, language } : result;
}

export async function readinessStatus(env, request = fetch, query) {
  const [postgres, functions] = await Promise.allSettled([
    Promise.resolve().then(async () => {
      const [row] = await (query ?? database(env))("SELECT to_regclass('public.voice_receipt') IS NOT NULL AS ready");
      return row?.ready === true;
    }),
    checkFunctions(env.NEON_BRANCH_ID, env.NEON_FUNCTION_HOST_SUFFIX, request),
  ]);
  return {
    postgres: postgres.status === 'fulfilled' && postgres.value,
    functions: functions.status === 'fulfilled' && functions.value,
  };
}

async function checkFunctions(branchId, suffix, request) {
  if (!/^br-[a-z0-9-]+$/.test(branchId ?? '') ||
      !/^\.compute\.[a-z0-9.-]+\.neon\.tech$/.test(suffix ?? '')) return false;
  const response = await request(`https://${branchId}-hello${suffix}/`, {
    signal: AbortSignal.timeout(8000),
    redirect: 'error',
  });
  return response.ok && (await response.text()) === 'Hello from Neon Functions';
}
