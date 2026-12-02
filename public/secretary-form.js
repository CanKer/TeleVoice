const form = document.querySelector('form');
const status = form.querySelector('output');
const button = form.querySelector('button');
const descriptions = {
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
  button.disabled = true;
  status.textContent = 'Verificando y enviando…';
  try {
    const response = await fetch('/api/secretary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token.value },
      body: JSON.stringify({ recipientId: recipientId.value, text: text.value }),
    });
    const result = await response.json();
    status.textContent = result.state === 'sent'
      ? 'Telegram confirmó la nota de voz. Mensaje ' + result.messageId + '.'
      : descriptions[result.state] ?? (response.status === 401
        ? 'Clave de acceso inválida.' : 'El servicio no pudo confirmar la solicitud.');
  } catch {
    status.textContent = 'No se pudo confirmar el envío. Revisa el chat de destino.';
  } finally {
    button.disabled = false;
  }
});
