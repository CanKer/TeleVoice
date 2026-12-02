# TeleVoice

Personal voice-note delivery to a fixed private Telegram chat. Review the Polish translation in ChatGPT, paste it into the bridge, and explicitly confirm delivery. The owner can forward the resulting Telegram voice note manually.

## Cloud setup

1. Import this GitHub repository into a Vercel Hobby account eligible for personal noncommercial use.
2. Create a Neon Free database and run `schema.sql` in its SQL editor.
3. Set server-side Vercel environment variables `DATABASE_URL`, `OWNER_TOKEN` (a long random value), `AUDIO_KEY` (32 random bytes, base64), `ELEVENLABS_API_KEY` (TTS-only and quota limited), `ELEVENLABS_VOICE_ID`, `TELEGRAM_BOT_TOKEN`, and `TELEGRAM_OWNER_CHAT_ID`. Keep all real values out of Git and chat.
4. Verify ownership and existing webhook configuration for the bot. Outbound delivery works alongside an existing webhook. For a bot without an active webhook, the optional `/api/telegram` route acknowledges updates without running commands. Configure its `TELEGRAM_WEBHOOK_SECRET` before registration.
5. Open the deployed app after the owner has approved one short credit-consuming test. Confirm Telegram returns and displays a voice note.

The API takes a UUID v4 and exact approved text. Retry using the same UUID and text. Receipts persist after delivery. Encrypted audio can be retried for 15 minutes. The next authorized request removes expired audio, so expired bytes can remain encrypted during inactivity. Ambiguous paid generation and ambiguous delivery never auto-retry. The web form retains its approval ID in the same tab for identical text.

Run `npm ci && npm test` under Node 22. This standalone bridge has no AICC MCP or DynamoDB access.

## Neon readiness

Run `npm run build` to build the static output and load the API modules. For
Vercel production, set `DATABASE_URL` as a server-side secret and set
`NEON_BRANCH_ID` and `NEON_FUNCTION_HOST_SUFFIX` from the Neon deployment.
The owner-authenticated `GET /api/readiness` checks Postgres and the deployed
Neon function without sending a message or generating audio. Apply
`schema.sql` before checking readiness.

## Secretary Mode for approved voice notes

Vercel receives the bot's Telegram Business updates at `/api/telegram`.
Set a Telegram webhook secret in `TELEGRAM_WEBHOOK_SECRET`, the account and
single private destination in `SECRETARY_OWNER_ID` and `SECRETARY_PEER_ID`,
and the delivered TeleVoice receipt UUID in `SECRETARY_SOURCE_RECEIPT_ID`.
Apply the current `schema.sql` to Neon before connecting the webhook.

The owner approves the exact text and recipient at `/secretary.html`. The owner can prepare and listen privately, then approve sending that same take, or reuse the configured earlier note. The
workflow verifies the active connection, reply permission and recent incoming
message from that destination. It confirms the registered sender after delivering native voice media. For a new note it binds an idempotency key to the approval and can reuse encrypted audio for a definitive delivery retry. A delivery with an uncertain result does not retry automatically. The webhook stores connection and timing metadata only.

## Polish and Russian

Send `language: "pl"` or `language: "ru"` with a secretary request. Omit it
for Polish. Use the same UUID, text, recipient, language and model throughout
`prepare`, `listen` and `send_prepared`. A previously issued Polish UUID is
still valid with the original approval. Polish v3 previews use the existing
Robust setting. Russian v3 uses the default voice settings used in the earlier
successful Russian tests.

Apply [the additive migration](migrations/001-televoice-mcp.sql) to existing
databases, followed by [the direct-delivery migration](migrations/002-televoice-direct-delivery.sql).
New databases can use `schema.sql`.

## ChatGPT MCP

Connect `https://televoice696969.vercel.app/api/mcp` using Streamable HTTP
and **OAuth with Client ID Metadata Documents (CIMD)**. The server discovers
the fixed ChatGPT client and supports authorization code with PKCE S256. Use
the existing TeleVoice owner credential only in the TeleVoice consent page.
OAuth access tokens are separate from the owner credential. They are valid
for 15 minutes and refreshable for up to 30 days. Rotating the owner credential
invalidates existing grants. Discovery exposes tool descriptions before login.
All tool executions require OAuth.

In ChatGPT web, open **Plugins → + → Add custom MCP server**, enter the MCP URL,
choose **OAuth** and **CIMD**, and connect. An eligible workspace and permission
to invoke write tools are required for preparation and delivery.

| Tool | Input | Output |
| --- | --- | --- |
| `televoice_readiness` | `{}` | `postgres` and `functions` booleans, without provider calls. |
| `televoice_generate_and_send` | Note details below | Generates and sends the approved text from the owner's Telegram account. Returns the receipt ID, delivery state, Telegram message ID, and credit consumption if reported. |
| `televoice_prepare` | Note details below | Receipt state and, when ready, `id`, `language` and `approvalUrl`. Generates once per UUID. |
| `televoice_listen` | Same note details | MP3 for supported clients and a browser link. Large takes use the browser link. |
| `televoice_send` | Same note details | `approval_required` until the owner approves in TeleVoice. Returns `delivered` and `messageId` on confirmed delivery. |

Note details are `id` (UUID v4), `recipientId` (authorized Telegram chat ID as a
string), `text` (exact approved message, 1–1000 characters), `language`
(`pl` by default or `ru`), and optional `model: "eleven_v4"` (omit for v3).
For direct delivery, review and approve the exact translation, destination
and language in ChatGPT. The tool is declared as a consequential write, and
ChatGPT applies its action-confirmation policy. TeleVoice requires a grant
with the `televoice:send` scope. Existing connections may need a one-time
reauthorization to add that scope. Reuse the same UUID for retries.

For the optional preview workflow, open `approvalUrl`, enter the exact text and recipient,
listen to the existing take and click **Autorizar envío desde ChatGPT**. Enter
the owner credential only on TeleVoice. Return to ChatGPT to request delivery.
An approval applies to one receipt and is consumed atomically when delivery
starts. A rejected delivery can be authorized again while the preview is
available. An uncertain delivery never repeats automatically.
