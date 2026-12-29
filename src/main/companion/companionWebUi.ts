export function buildCompanionHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <title>Roblue Companion</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #111215; color: #eaedf2; display: flex; flex-direction: column; min-height: 100vh; }
    header { padding: 12px 14px; background: #181a1f; border-bottom: 1px solid rgba(255,255,255,0.1); display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    header strong { font-size: 15px; }
    #status { font-size: 11px; color: #7cc4a0; }
    main { flex: 1; padding: 12px; display: flex; flex-direction: column; gap: 10px; max-width: 720px; width: 100%; margin: 0 auto; }
    select, input, button, textarea { font: inherit; color: #eaedf2; background: #1f2228; border: 1px solid rgba(255,255,255,0.15); border-radius: 10px; padding: 9px 11px; }
    button { cursor: pointer; font-weight: 600; }
    button.primary { background: #3b63f6; border-color: #3b63f6; color: #f8faff; }
    button.danger { background: rgba(207,99,111,0.2); border-color: rgba(207,99,111,0.45); }
    .card { padding: 10px 12px; border-radius: 12px; background: #181a1f; border: 1px solid rgba(255,255,255,0.08); }
    .part { white-space: pre-wrap; word-break: break-word; font-size: 13px; line-height: 1.45; }
    .part-role { font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: #9ca3b0; margin-bottom: 4px; }
    .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    form.composer { position: sticky; bottom: 0; padding: 10px 12px; background: #181a1f; border-top: 1px solid rgba(255,255,255,0.1); display: flex; gap: 8px; }
    form.composer input { flex: 1; min-width: 0; }
    #error { color: #e3959e; font-size: 12px; display: none; }
  </style>
</head>
<body>
  <header>
    <strong>Roblue Companion</strong>
    <span id="status">Connecting…</span>
  </header>
  <main>
    <div id="error" class="card"></div>
    <div class="row">
      <select id="sessionSelect" aria-label="Chat session"></select>
      <button id="refreshBtn" type="button">Refresh</button>
    </div>
    <div id="timeline"></div>
  </main>
  <form class="composer" id="composerForm">
    <input id="promptInput" type="text" placeholder="Send follow-up prompt…" autocomplete="off" />
    <button class="primary" type="submit">Send</button>
  </form>
  <script>
    (function () {
      let token = '';
      if (window.location.hash && window.location.hash.includes('token=')) {
        const params = new URLSearchParams(window.location.hash.slice(1));
        token = params.get('token') || '';
        window.history.replaceState(null, '', '/');
      }
      const statusEl = document.getElementById('status');
      const errorEl = document.getElementById('error');
      const selectEl = document.getElementById('sessionSelect');
      const timelineEl = document.getElementById('timeline');
      const formEl = document.getElementById('composerForm');
      const inputEl = document.getElementById('promptInput');
      const refreshBtn = document.getElementById('refreshBtn');
      let currentSessionId = '';
      let eventSource = null;

      function showError(msg) {
        if (!msg) { errorEl.style.display = 'none'; return; }
        errorEl.textContent = msg;
        errorEl.style.display = 'block';
      }

      async function api(path, options) {
        const headers = Object.assign({ 'Content-Type': 'application/json' }, options && options.headers || {});
        if (token) headers['Authorization'] = 'Bearer ' + token;
        const res = await fetch(path, Object.assign({ credentials: 'same-origin' }, options || {}, { headers }));
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
        return data;
      }

      function renderParts(session) {
        timelineEl.replaceChildren();
        const parts = (session && session.parts) || [];
        for (const part of parts) {
          const card = document.createElement('div');
          card.className = 'card part';
          const role = document.createElement('div');
          role.className = 'part-role';
          role.textContent = part.kind;
          card.appendChild(role);

          if (part.kind === 'user_message' || part.kind === 'agent_message' || part.kind === 'thinking') {
            const body = document.createElement('div');
            body.textContent = part.text || '';
            card.appendChild(body);
          } else if (part.kind === 'error') {
            const body = document.createElement('div');
            body.textContent = part.message || 'Error';
            card.appendChild(body);
          } else if (part.kind === 'permission') {
            const title = document.createElement('div');
            title.textContent = (part.title || 'Permission') + ' (' + part.status + ')';
            card.appendChild(title);
            if (part.status === 'pending' && Array.isArray(part.options)) {
              const row = document.createElement('div');
              row.className = 'row';
              row.style.marginTop = '8px';
              for (const opt of part.options) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = opt.kind && opt.kind.startsWith('allow') ? 'primary' : 'danger';
                btn.textContent = opt.name || opt.optionId;
                btn.addEventListener('click', () => {
                  api('/api/permissions/' + encodeURIComponent(part.permissionId), {
                    method: 'POST',
                    body: JSON.stringify({ optionId: opt.optionId })
                  }).then(() => loadSession(currentSessionId)).catch((err) => showError(err.message));
                });
                row.appendChild(btn);
              }
              card.appendChild(row);
            }
          } else if (part.kind === 'changes') {
            const files = part.files || [];
            const title = document.createElement('div');
            title.textContent = files.length + ' changed file(s)';
            card.appendChild(title);
            const hasPending = files.some((f) => f.decision === 'pending');
            if (hasPending) {
              const row = document.createElement('div');
              row.className = 'row';
              row.style.marginTop = '8px';
              for (const action of ['accept', 'revert']) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = action === 'accept' ? 'primary' : 'danger';
                btn.textContent = action === 'accept' ? 'Accept all' : 'Revert all';
                btn.addEventListener('click', () => {
                  api('/api/sessions/' + encodeURIComponent(session.id) + '/turns/' + encodeURIComponent(part.turnId) + '/decide', {
                    method: 'POST',
                    body: JSON.stringify({ action })
                  }).then(() => loadSession(currentSessionId)).catch((err) => showError(err.message));
                });
                row.appendChild(btn);
              }
              card.appendChild(row);
            }
          } else {
            const body = document.createElement('div');
            body.textContent = part.title || part.kind;
            card.appendChild(body);
          }
          timelineEl.appendChild(card);
        }
      }

      async function loadSession(id) {
        if (!id) return;
        currentSessionId = id;
        const session = await api('/api/sessions/' + encodeURIComponent(id));
        renderParts(session);
      }

      async function loadState() {
        const state = await api('/api/state');
        selectEl.replaceChildren();
        for (const sess of state.sessions || []) {
          const opt = document.createElement('option');
          opt.value = sess.id;
          opt.textContent = sess.title;
          selectEl.appendChild(opt);
        }
        if (!currentSessionId && state.sessions && state.sessions[0]) {
          currentSessionId = state.sessions[0].id;
        }
        if (currentSessionId) {
          selectEl.value = currentSessionId;
          await loadSession(currentSessionId);
        }
      }

      function connectEvents() {
        if (eventSource) eventSource.close();
        eventSource = new EventSource('/api/events');
        eventSource.onopen = () => { statusEl.textContent = 'Connected'; };
        eventSource.onerror = () => { statusEl.textContent = 'Disconnected'; };
        eventSource.onmessage = () => {
          if (currentSessionId) {
            loadSession(currentSessionId).catch(() => undefined);
          }
        };
      }

      selectEl.addEventListener('change', () => {
        loadSession(selectEl.value).catch((err) => showError(err.message));
      });
      refreshBtn.addEventListener('click', () => {
        loadState().catch((err) => showError(err.message));
      });
      formEl.addEventListener('submit', (e) => {
        e.preventDefault();
        const text = inputEl.value.trim();
        if (!text || !currentSessionId) return;
        showError('');
        api('/api/sessions/' + encodeURIComponent(currentSessionId) + '/messages', {
          method: 'POST',
          body: JSON.stringify({ text })
        }).then(() => {
          inputEl.value = '';
          return loadSession(currentSessionId);
        }).catch((err) => showError(err.message));
      });

      (async () => {
        try {
          if (token) await api('/api/auth', { method: 'POST', body: '{}' });
          await loadState();
          connectEvents();
          showError('');
        } catch (err) {
          statusEl.textContent = 'Unauthorized';
          showError(err.message || 'Scan a fresh QR code in Roblue to pair.');
        }
      })();
    })();
  </script>
</body>
</html>`
}
