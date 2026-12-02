import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { authenticateMcp, bearerChallenge, issuer, scope } from '../oauth.js';
import { database, readinessStatus, secretaryRequest } from '../server.js';

const noteSchema = z.strictObject({
  id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
  recipientId: z.string().regex(/^[1-9][0-9]{0,15}$/),
  text: z.string().refine(text => text.trim() && [...text].length <= 1000),
  language: z.enum(['pl', 'ru']).default('pl'),
  model: z.literal('eleven_v4').optional().describe('Omit for Eleven v3. Preserve across calls.'),
});
const securitySchemes = [{ type: 'oauth2', scopes: [scope] }];
const json = result => ({
  content: [{ type: 'text', text: JSON.stringify(result) }],
  structuredContent: result,
});
const approvalLink = input => {
  const fields = { take: input.id, language: input.language, ...(input.model && { model: input.model }) };
  return issuer + '/secretary.html#' + new URLSearchParams(fields);
};

export function createMcpServer({ authorized, env, query, request = fetch }) {
  const server = new McpServer({ name: 'televoice', version: '1.0.0' }, {
    instructions: 'Translate first and obtain approval for the exact text and recipient before preparing. ' +
      'Use the same receipt ID, text, recipient, language and model when listening or sending. ' +
      'Give the user the approval URL from prepare/listen. Only the owner can grant delivery approval there. ' +
      'Call televoice_send only after the user confirms. Never start a replacement generation automatically.',
  });
  function register(name, title, description, inputSchema, readOnly, handler) {
    server.registerTool(name, {
      title, description, inputSchema,
      annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: !readOnly, idempotentHint: true },
      _meta: { securitySchemes },
    }, async input => {
      if (!authorized) return {
        isError: true,
        content: [{ type: 'text', text: 'Connect to TeleVoice before running this tool.' }],
        _meta: { 'mcp/www_authenticate': [bearerChallenge('invalid_token')] },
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
  let authorized = false;
  try {
    if (req.headers.authorization) {
      query = env.DATABASE_URL ? database(env) : undefined;
      authorized = !!query && await authenticateMcp(req.headers.authorization, env.OWNER_TOKEN, query);
      if (!authorized) {
        res.setHeader('WWW-Authenticate', bearerChallenge('invalid_token'));
        return res.status(401).end();
      }
    }
  } catch {
    return res.status(503).end();
  }
  const server = createMcpServer({ authorized, env, query });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
