import { database } from '../server.js';
import {
  authorizationParams, authorizationServer, authorizeOwner, exchangeToken, issuer,
  protectedResource, requestsDirectDelivery, verifyChatGptClient,
} from '../oauth.js';

const allowedFields = [
  'client_id', 'resource', 'redirect_uri', 'response_type', 'code_challenge',
  'code_challenge_method', 'state', 'scope',
];
const escape = value => value.replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function paramsFrom(body) {
  if (typeof body === 'string') return new URLSearchParams(body);
  if (body && Object.values(body).every(value => typeof value === 'string')) return new URLSearchParams(body);
  return new URLSearchParams();
}

function consent(params) {
  const hidden = allowedFields.filter(name => params.has(name)).map(name =>
    `<input type="hidden" name="${name}" value="${escape(params.get(name))}">`).join('');
  return `<!doctype html><html lang="es"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Autorizar TeleVoice</title>
<main><h1>Conectar TeleVoice a ChatGPT</h1>
<p>${requestsDirectDelivery(params)
    ? 'Autoriza a ChatGPT a generar y enviar notas de voz al chat privado autorizado. Confirma el destinatario, el texto y el idioma en ChatGPT antes de cada envío.'
    : 'Autoriza a ChatGPT a comprobar el servicio y preparar y escuchar notas de voz. La entrega de una toma previa requiere aprobación en TeleVoice.'}</p>
<form method="post" action="/oauth/authorize">${hidden}
<label>Clave de acceso de TeleVoice <input name="owner_token" type="password" required autocomplete="off"></label>
<button type="submit">Autorizar conexión</button>
</form></main></html>`;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const op = req.query?.op;
  if (op === 'resource' || op === 'metadata') {
    if (req.method !== 'GET') return res.status(405).end();
    return res.status(200).json(op === 'resource' ? protectedResource : authorizationServer);
  }
  const secret = process.env.OWNER_TOKEN;
  if (!secret || !process.env.DATABASE_URL) return res.status(503).json({ error: 'temporarily_unavailable' });

  const post = req.method === 'POST';
  if (op !== 'authorize' && op !== 'token') return res.status(404).end();
  if (!(post || (op === 'authorize' && req.method === 'GET'))) return res.status(405).end();
  if (post && !req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) {
    return res.status(400).json({ error: 'invalid_request' });
  }
  const params = paramsFrom(post ? req.body : Object.fromEntries(
    allowedFields.filter(name => req.query[name] !== undefined).map(name => [name, req.query[name]]),
  ));
  if (params.toString().length > 8192 || new Set(params.keys()).size !== [...params.keys()].length) {
    return res.status(400).json({ error: 'invalid_request' });
  }
  try {
    if (op === 'token') {
      if (req.headers.authorization) return res.status(400).json({ error: 'invalid_client' });
      const result = await exchangeToken(params, secret, database(process.env));
      return res.status(result.error ? 400 : 200).json(result);
    }
    if (!authorizationParams(params)) return res.status(400).json({ error: 'invalid_request' });
    if (post && req.headers.origin !== issuer) return res.status(403).json({ error: 'access_denied' });
    if (!await verifyChatGptClient()) return res.status(400).json({ error: 'invalid_client' });
    if (post) {
      const location = await authorizeOwner(params, secret, database(process.env));
      if (!location) return res.status(403).json({ error: 'access_denied' });
      res.setHeader('Location', location);
      return res.status(303).end();
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; form-action 'self' https://chatgpt.com; frame-ancestors 'none'; base-uri 'none'");
    // Keep Origin on the same-origin consent POST without sending a referrer to ChatGPT.
    res.setHeader('Referrer-Policy', 'same-origin');
    return res.status(200).send(consent(params));
  } catch {
    return res.status(503).json({ error: 'temporarily_unavailable' });
  }
}
