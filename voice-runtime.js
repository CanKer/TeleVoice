import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export function voiceRuntime(env, { robust = false, model = 'eleven_v3', language = 'pl', request = fetch } = {}) {
  const key = Buffer.from(env.AUDIO_KEY ?? '', 'base64');
  if (key.length !== 32 || !env.ELEVENLABS_API_KEY || !env.ELEVENLABS_VOICE_ID) return null;
  return {
    encrypt(audio) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      const bytes = Buffer.concat([cipher.update(audio), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), bytes]).toString('base64');
    },
    decrypt(value) {
      const bytes = Buffer.from(value, 'base64');
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
    },
    async synthesize(approvedText) {
      const voice = encodeURIComponent(env.ELEVENLABS_VOICE_ID);
      const response = await request(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: approvedText, model_id: model, language_code: language,
          ...(robust && model === 'eleven_v3' ? { voice_settings: { stability: 1 } } : {}),
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(25000),
      });
      if (!response.ok) throw new Error('synthesis_failed');
      const audio = Buffer.from(await response.arrayBuffer());
      if (!audio.length || audio.length > 4_000_000) throw new Error('audio_size');
      return { audio, requestId: response.headers.get('request-id'), cost: response.headers.get('x-character-count') };
    },
  };
}
