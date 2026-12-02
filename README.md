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

## Secretary Mode for one approved voice note

Vercel receives the bot's Telegram Business updates at `/api/telegram`.
Set a Telegram webhook secret in `TELEGRAM_WEBHOOK_SECRET`, the account and
single private destination in `SECRETARY_OWNER_ID` and `SECRETARY_PEER_ID`,
and the delivered TeleVoice receipt UUID in `SECRETARY_SOURCE_RECEIPT_ID`.
Apply the current `schema.sql` to Neon before connecting the webhook.

The owner approves the exact text and recipient at `/secretary.html`. The
workflow verifies the active connection, reply permission and recent incoming
message from that destination. It sends the voice file saved by Telegram and
confirms the registered sender. It makes one delivery attempt for the receipt
and destination. The webhook stores connection and timing metadata only.
