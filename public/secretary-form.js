const form = document.querySelector('form');
const status = form.querySelector('output');
const buttons = form.querySelectorAll('button');
const sendButton = form.querySelector('button[value="send_prepared"]');
const approvalButton = form.querySelector('button[value="approve_prepared"]');
const prepareButton = form.querySelector('button[value="prepare"]');
const reuseButton = form.querySelector('button[value="reuse"]');
const player = form.querySelector('audio');
let listened = false;
let audioUrl;
const link = new URLSearchParams(location.hash.slice(1));
const linkedTake = /^[0-9a-f-]{36}$/i.test(link.get('take') ?? '') ? link.get('take') : null;
const linkedModel = link.get('model') === 'eleven_v4' ? 'eleven_v4' : undefined;
if (linkedTake) {
  form.elements.language.value = link.get('language') === 'ru' ? 'ru' : 'pl';
  prepareButton.value = 'listen';
  prepareButton.textContent = 'Escuchar la toma preparada';
  sendButton.hidden = true;
  reuseButton.hidden = true;
  approvalButton.hidden = false;
}
const descriptions = {
  preview_unavailable: 'La toma ya no está disponible. Prepara otra si quieres continuar.',
  approval_conflict: 'La misma solicitud ya está vinculada a otra aprobación.',
  generation_unknown: 'ElevenLabs no confirmó la generación. No se repetirá automáticamente.',
  delivery_unknown: 'Telegram no confirmó la nota. Comprueba el chat antes de generar otra.',
  delivery_rejected: 'No se pudo entregar la nota. Puedes reintentar sin generarla mientras siga guardada.',
  audio_expired: 'Caducó el audio guardado para esta solicitud.',
  awaiting_recent_message: 'El chat autorizado debe enviarte un mensaje privado reciente.',
  approval_mismatch: 'El destinatario o el texto no coincide con la nota autorizada.',
  connection_unavailable: 'Comprueba que el bot esté conectado y tenga permiso para responder.',
  sending: 'El envío está en curso o su resultado sigue sin confirmarse.',
  unknown: 'Telegram no confirmó la entrega. Comprueba el chat.',
  rejected: 'Telegram rechazó la nota.',
  disabled: 'El modo secretaria aún no está habilitado.',
};
for (const field of [form.elements.recipientId, form.elements.text, form.elements.language]) {
  field.addEventListener('input', () => {
    listened = false;
    sendButton.disabled = true;
    approvalButton.disabled = true;
    player.hidden = true;
    player.removeAttribute('src');
    if (audioUrl) URL.revokeObjectURL(audioUrl);
  });
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const { recipientId, text, token, language } = form.elements;
  const mode = event.submitter?.value ?? prepareButton.value;
  if (['send_prepared', 'approve_prepared'].includes(mode) && !listened) return;
  const payload = { recipientId: recipientId.value, text: text.value, mode, language: mode === 'reuse' ? 'pl' : language.value };
  if (linkedTake && linkedModel) payload.model = linkedModel;
  const submit = data => fetch('/api/secretary', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token.value },
    body: JSON.stringify(data),
  });
  buttons.forEach(button => { button.disabled = true; });
  status.textContent = mode === 'prepare' ? 'Preparando la toma…' : 'Verificando y enviando…';
  try {
    if (mode !== 'reuse') {
      const keyFields = [payload.recipientId, payload.text];
      if (payload.language !== 'pl') keyFields.push(payload.language);
      const digest = await crypto.subtle.digest(
        'SHA-256', new TextEncoder().encode(JSON.stringify(keyFields)),
      );
      const hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
      const key = 'secretary-preview:' + hash;
      payload.id = linkedTake ?? sessionStorage.getItem(key) ?? crypto.randomUUID();
      if (!linkedTake) sessionStorage.setItem(key, payload.id);
    }
    const response = await submit(payload);
    let result;
    if (mode !== 'listen') result = await response.json();
    if (mode === 'listen' || (mode === 'prepare' && result.state === 'ready')) {
      const preview = mode === 'listen' ? response : await submit({ ...payload, mode: 'listen' });
      if (preview.ok && preview.headers.get('Content-Type')?.startsWith('audio/')) {
        if (audioUrl) URL.revokeObjectURL(audioUrl);
        audioUrl = URL.createObjectURL(await preview.blob());
        player.src = audioUrl;
        player.hidden = false;
        if (form.elements.recipientId.value === payload.recipientId && form.elements.text.value === payload.text &&
            form.elements.language.value === payload.language) {
          listened = true;
          status.textContent = 'Escucha la toma y confirma el envío si suena bien.';
        } else {
          player.hidden = true;
          status.textContent = 'El texto o destinatario cambió. Confirma la toma correspondiente.';
        }
        return;
      }
      status.textContent = 'La toma ya no se puede reproducir.';
      return;
    }
    if (result.state === 'approved') {
      listened = false;
      status.textContent = 'Envío autorizado para esta toma. Vuelve a ChatGPT para enviarla.';
    } else if (['sent', 'delivered'].includes(result.state)) {
      listened = false;
      status.textContent = 'Telegram confirmó la nota de voz. Mensaje ' + result.messageId + '.';
    } else {
      status.textContent = descriptions[result.state] ?? (response.status === 401
        ? 'Clave de acceso inválida.' : 'El servicio no pudo confirmar la solicitud.');
    }
  } catch {
    status.textContent = 'No se pudo confirmar la solicitud.';
  } finally {
    buttons.forEach(button => { button.disabled = false; });
    sendButton.disabled = !listened;
    approvalButton.disabled = !listened;
  }
});
