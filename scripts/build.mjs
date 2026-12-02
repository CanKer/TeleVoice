import { cp, mkdir } from 'node:fs/promises';

await Promise.all([
  import('../api/voice.js'), import('../api/telegram.js'), import('../api/readiness.js'),
  import('../api/secretary.js'), import('../api/mcp.js'), import('../api/oauth.js'),
]);
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
await cp(new URL('../public/', import.meta.url), new URL('../dist/', import.meta.url), {
  recursive: true,
});
console.log('TeleVoice build: API modules loaded and static assets copied to dist.');
