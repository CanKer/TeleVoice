const form = document.querySelector('form');
const status = form.querySelector('output');
const button = form.querySelector('button');
const labels = {
  delivered: 'Nota enviada a tu Telegram.',
  delivery_rejected: 'Telegram rechazó la entrega. Puedes reintentar esta solicitud durante 15 minutos.',
  delivery_unknown: 'Entrega sin confirmar. Revisa Telegram antes de volver a generar.',
  generation_unknown: 'Generación sin confirmar. No se generará otra vez automáticamente.',
  generating: 'Generación en curso o sin confirmar. Consulta con la misma solicitud.',
  sending: 'Entrega en curso o sin confirmar. Revisa Telegram.',
  audio_expired: 'Venció el plazo de reintento de entrega.',
};
form.addEventListener('submit', async event => {
  event.preventDefault();
  const { text, token } = form.elements;
  const approved = text.value;
  button.disabled = true;
  try {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(approved));
    const storageKey = 'voice:' + Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
    const id = sessionStorage.getItem(storageKey) ?? crypto.randomUUID();
    sessionStorage.setItem(storageKey, id);
    status.textContent = 'Procesando…';
    const response = await fetch('/api/voice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token.value },
      body: JSON.stringify({ id, text: approved }),
    });
    const result = await response.json();
    status.textContent = labels[result.state] ?? (response.status === 401
      ? 'Clave de acceso inválida.' : 'Solicitud sin confirmar. Reintenta con el mismo texto.');
  } catch {
    status.textContent = 'Sin confirmación. Reintenta con el mismo texto en esta pestaña.';
  } finally {
    button.disabled = false;
  }
});
