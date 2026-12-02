import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { authenticateMcp, bearerChallenge, deliveryScope, issuer, scope } from '../oauth.js';
import { database, readinessStatus, secretaryRequest } from '../server.js';

const noteSchema = z.strictObject({
  id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
  recipientId: z.string().regex(/^[1-9][0-9]{0,15}$/),
  text: z.string().refine(text => text.trim() && [...text].length <= 1000),
  language: z.enum(['pl', 'ru']).default('pl'),
  model: z.literal('eleven_v4').optional().describe('Omit for Eleven v3. Preserve across calls.'),
});
const json = result => ({
  content: [{ type: 'text', text: JSON.stringify(result) }],
  structuredContent: result,
});
const approvalLink = input => {
  const fields = { take: input.id, language: input.language, ...(input.model && { model: input.model }) };
  return issuer + '/secretary.html#' + new URLSearchParams(fields);
};

export function createMcpServer({ authorized, directSend = false, env, query, request = fetch }) {
  const server = new McpServer({ name: 'televoice', version: '1.1.0' }, {
    instructions: 'Translate first. In the current conversation, show the exact translated text, language and ' +
      'recipient and wait for the user to explicitly approve them before calling televoice_generate_and_send. ' +
      'Honor the ChatGPT confirmation if prompted. Offer prepare/listen only if the user requests a preview. ' +
      'For preview delivery, use the same receipt ID, text, recipient, language and model and share its approval URL. ' +
      'Reuse an existing receipt ID on retry. Never start a replacement generation automatically.',
  });
  function register(name, title, description, inputSchema, readOnly, handler, direct = false) {
    const requiredScopes = direct ? [scope, deliveryScope] : [scope];
    server.registerTool(name, {
      title, description, inputSchema,
      annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: !readOnly, idempotentHint: true },
      _meta: { securitySchemes: [{ type: 'oauth2', scopes: requiredScopes }] },
    }, async input => {
      if (!authorized || (direct && !directSend)) return {
        isError: true,
        content: [{ type: 'text', text: authorized
          ? 'Authorize direct delivery in the TeleVoice connection once to use this tool.'
          : 'Connect to TeleVoice before running this tool.' }],
        _meta: {
          'mcp/www_authenticate': [bearerChallenge(authorized ? 'insufficient_scope' : 'invalid_token', requiredScopes.join(' '))],
        },
      };
      try {
        return await handler(input);
      } catch {
        return json({ state: 'service_unavailable' });
      }
    });
  }
  function note(input, mode) {
    return secretaryRequest({ ...input, mode }, env, { query, request, requireApproval: mode === 'send_prepared' });
  }
  register('televoice_readiness', 'Check TeleVoice availability', 'Check Neon and TeleVoice without sending or generating audio.',
    z.strictObject({}), true, async () => json(await readinessStatus(env, request, query)));
  register('televoice_generate_and_send', 'Generate and send a Telegram voice note',
    'Only call after the user explicitly approves the exact translated text, language, and Telegram recipient in this conversation. ' +
    'Consumes ElevenLabs credits for a new receipt and sends a native voice note from the owner’s Telegram account. ' +
    'Honor all client confirmation prompts. Reuse the same UUID for retries.',
    noteSchema, false, async input => {
      const result = await secretaryRequest({ ...input, mode: 'new' }, env, { query, request, allowDirectModel: true });
      return json({ ...result, id: input.id });
    }, true);
  register('televoice_prepare', 'Prepare a private voice note',
    'Generate a single preview using ElevenLabs credits from the exact text and recipient the owner has approved. Supply a UUID v4 and reuse it on retries. Share the approval URL and exact text with the owner.',
    noteSchema, false, async input => {
      const result = await note(input, 'prepare');
      return json(result.state === 'ready' ? {
        ...result, id: input.id, language: input.language, approvalUrl: approvalLink(input),
      } : result);
    });
  register('televoice_listen', 'Retrieve the prepared voice note',
    'Retrieve the existing MP3 preview for these exact approval details. The approval URL also plays the preview in the owner’s browser.',
    noteSchema, true, async input => {
      const result = await note(input, 'listen');
      if (!result.audio) return json(result);
      const reply = json({ state: 'ready', id: input.id, language: input.language, approvalUrl: approvalLink(input) });
      // A larger base64 payload would exceed the Vercel function response limit.
      if (result.audio.length <= 3_000_000) reply.content.push({
        type: 'audio', mimeType: 'audio/mpeg', data: result.audio.toString('base64'),
      });
      return reply;
    });
  register('televoice_send', 'Send the approved note in Telegram',
    'Send the exact prepared take to the approved private Telegram chat from the owner’s account. The owner must first approve this take using its TeleVoice approval URL. Never generates audio.',
    noteSchema, false, async input => {
      const result = await note(input, 'send_prepared');
      if (result.state === 'approval_required') return json({ ...result, approvalUrl: approvalLink(input) });
      return json(result.state === 'delivered' ? { ...result, id: input.id } : result);
    });
  return server;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.headers.origin && ![issuer, 'https://chatgpt.com'].includes(req.headers.origin)) {
    return res.status(403).end();
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).end();
  }
  const env = process.env;
  let query;
  let grant;
  try {
    if (req.headers.authorization) {
      query = env.DATABASE_URL ? database(env) : undefined;
      grant = query && await authenticateMcp(req.headers.authorization, env.OWNER_TOKEN, query);
      if (!grant) {
        res.setHeader('WWW-Authenticate', bearerChallenge('invalid_token'));
        return res.status(401).end();
      }
    }
  } catch {
    return res.status(503).end();
  }
  const server = createMcpServer({ authorized: !!grant, directSend: grant?.directSend, env, query });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
