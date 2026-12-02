const form = document.querySelector('form');
const status = form.querySelector('output');
const buttons = form.querySelectorAll('button');
const descriptions = {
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
form.addEventListener('submit', async event => {
  event.preventDefault();
  const { recipientId, text, token } = form.elements;
  const mode = event.submitter?.value === 'reuse' ? 'reuse' : 'new';
  const payload = { recipientId: recipientId.value, text: text.value, mode };
  buttons.forEach(button => { button.disabled = true; });
  status.textContent = 'Verificando y enviando…';
  try {
    if (mode === 'new') {
      const digest = await crypto.subtle.digest(
        'SHA-256', new TextEncoder().encode(JSON.stringify([payload.recipientId, payload.text])),
      );
      const hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
      const key = 'secretary:' + hash;
      payload.id = sessionStorage.getItem(key) ?? crypto.randomUUID();
      sessionStorage.setItem(key, payload.id);
    }
    const response = await fetch('/api/secretary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token.value },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    status.textContent = ['sent', 'delivered'].includes(result.state)
      ? 'Telegram confirmó la nota de voz. Mensaje ' + result.messageId + '.'
      : descriptions[result.state] ?? (response.status === 401
        ? 'Clave de acceso inválida.' : 'El servicio no pudo confirmar la solicitud.');
  } catch {
    status.textContent = 'No se pudo confirmar el envío. Revisa el chat de destino.';
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
});
