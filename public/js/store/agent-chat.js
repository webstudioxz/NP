(() => {
  const storeId = new URLSearchParams(window.location.search).get('tienda') || '';
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(storeId)) return;

  const request = async (path, options = {}) => {
    const response = await fetch(path, {
      ...options,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { ...(options.headers || {}), ...(options.body ? { 'Content-Type': 'application/json' } : {}) }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.success === false) throw new Error(data.error || 'No se pudo conectar con el asistente.');
    return data;
  };

  const addBubble = (container, content, sender) => {
    const bubble = document.createElement('div');
    bubble.className = 'store-agent-bubble ' + sender;
    bubble.textContent = String(content || '');
    container.appendChild(bubble);
    container.scrollTop = container.scrollHeight;
  };

  async function initialize() {
    try {
      const config = await request('/api/agente/public/' + encodeURIComponent(storeId) + '/config');
      if (!config.enabled) return;
      const root = document.createElement('div');
      root.className = 'store-agent-widget';
      root.innerHTML = '<section class="store-agent-panel" hidden aria-label="Conversación con el asistente">' +
        '<header class="store-agent-head"><div class="store-agent-head-copy"><strong class="store-agent-name"></strong><small>Asistente de esta tienda · Atención web</small></div>' +
        '<button class="store-agent-close" type="button" aria-label="Cerrar conversación">×</button></header>' +
        '<div class="store-agent-messages" role="log" aria-live="polite" aria-relevant="additions"></div>' +
        '<div class="store-agent-status" aria-live="polite">Preparando conversación…</div>' +
        '<form class="store-agent-compose"><input type="text" maxlength="1000" autocomplete="off" placeholder="Escribe tu pregunta…" aria-label="Tu mensaje" required>' +
        '<button type="submit" aria-label="Enviar mensaje">➤</button></form>' +
        '<p class="store-agent-privacy">No compartas contraseñas, datos bancarios ni información sensible.</p></section>' +
        '<button class="store-agent-launch" type="button" aria-expanded="false"><span class="store-agent-launch-icon" aria-hidden="true">✦</span><span>Hablar con el asistente</span></button>';
      document.body.appendChild(root);

      const panel = root.querySelector('.store-agent-panel');
      const launch = root.querySelector('.store-agent-launch');
      const close = root.querySelector('.store-agent-close');
      const messages = root.querySelector('.store-agent-messages');
      const status = root.querySelector('.store-agent-status');
      const form = root.querySelector('.store-agent-compose');
      const input = form.querySelector('input');
      const send = form.querySelector('button');
      root.querySelector('.store-agent-name').textContent = config.agentName || 'Asistente de la tienda';
      let sessionReady = false;
      let sending = false;

      const openChat = async () => {
        panel.hidden = false;
        launch.setAttribute('aria-expanded', 'true');
        launch.hidden = true;
        if (sessionReady) { input.focus(); return; }
        status.textContent = 'Conectando de forma segura…';
        try {
          const session = await request('/api/agente/public/' + encodeURIComponent(storeId) + '/session', { method: 'POST', body: '{}' });
          messages.replaceChildren();
          if (session.messages?.length) {
            for (const item of session.messages) addBubble(messages, item.content, item.sender === 'user' ? 'visitor' : 'assistant');
          } else {
            addBubble(messages, 'Hola. Puedo ayudarte a consultar productos, precios y disponibilidad de esta tienda. ¿Qué estás buscando?', 'assistant');
          }
          sessionReady = true;
          status.textContent = 'Conectado · Consulta el catálogo de esta tienda';
          input.focus();
        } catch (error) {
          status.textContent = error.message || 'No se pudo iniciar el chat.';
        }
      };

      launch.addEventListener('click', openChat);
      close.addEventListener('click', () => {
        panel.hidden = true;
        launch.hidden = false;
        launch.setAttribute('aria-expanded', 'false');
        launch.focus();
      });

      form.addEventListener('submit', async event => {
        event.preventDefault();
        const message = input.value.trim();
        if (!message || sending) return;
        if (!sessionReady) {
          await openChat();
          if (!sessionReady) return;
        }
        sending = true;
        input.disabled = true;
        send.disabled = true;
        addBubble(messages, message, 'visitor');
        input.value = '';
        status.textContent = 'El asistente está consultando el catálogo…';
        try {
          const result = await request('/api/agente/public/' + encodeURIComponent(storeId) + '/messages', {
            method: 'POST',
            body: JSON.stringify({ message, request_id: crypto.randomUUID() })
          });
          for (const item of (result.messages || []).filter(item => item.sender === 'assistant')) {
            addBubble(messages, item.content, 'assistant');
          }
          status.textContent = result.sentinelaRecorded ? 'Respuesta generada · Actividad registrada' : 'Respuesta generada · Registro de actividad pendiente';
        } catch (error) {
          sessionReady = false;
          status.textContent = error.message || 'No se pudo enviar el mensaje.';
          addBubble(messages, 'No pude procesar tu mensaje. Puedes intentarlo nuevamente.', 'assistant');
        } finally {
          sending = false;
          input.disabled = false;
          send.disabled = false;
          input.focus();
        }
      });
    } catch (error) {
      console.warn('[StoreAgentWidget] Atención web no disponible:', error.message);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, { once: true });
  else initialize();
})();