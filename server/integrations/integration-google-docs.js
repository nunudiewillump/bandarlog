(() => {
  const byId = (id) => document.getElementById(id);
  const groupPath = /^\/g\/[a-f0-9]{32}(?=\/integraciones\/google-docs$)/.exec(
    location.pathname,
  )?.[0];
  const status = byId('status');
  if (!groupPath) {
    status.textContent = 'Abre esta página desde el complemento de Google Docs.';
    return;
  }

  const fragment = new URLSearchParams(location.hash.slice(1));
  const challenge = fragment.get('challenge');
  if (challenge !== null && !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(challenge)) {
    status.textContent =
      'La solicitud de vinculación no es válida. Vuelve a generarla en Google Docs.';
    return;
  }

  async function initialize() {
    const response = await fetch(groupPath + '/api/me', { cache: 'no-store' });
    if (response.status === 401 || response.status === 428) {
      const signin = byId('signin');
      signin.href = groupPath + '/';
      signin.hidden = false;
      status.textContent = 'Vuelve a esta pestaña y recárgala después de iniciar sesión.';
      return;
    }
    if (!response.ok) throw new Error();
    const { group, csrf } = await response.json();
    if (typeof csrf !== 'string' || !group?.name) throw new Error();
    byId('group').textContent = group.name;
    byId('group').hidden = false;
    status.textContent = '';

    const provider = groupPath + '/api/integration-settings/google-docs';
    const headers = { 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' };
    if (challenge !== null) {
      byId('consent').hidden = false;
      const approve = byId('approve');
      approve.onclick = async () => {
        approve.disabled = true;
        status.textContent = 'Generando el código…';
        try {
          const response = await fetch(provider + '/authorize', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              code_challenge: challenge,
              code_challenge_method: 'S256',
              allow_analysis: true,
            }),
          });
          if (!response.ok) throw new Error();
          const { code } = await response.json();
          if (!/^[a-f0-9]{64}$/.test(code)) throw new Error();
          byId('code').value = code;
          byId('consent').hidden = true;
          byId('approved').hidden = false;
          history.replaceState(null, '', location.pathname);
          status.textContent = 'Código listo.';
        } catch {
          status.textContent =
            'No se pudo generar el código. Comprueba si la integración está activa para este grupo.';
          approve.disabled = false;
        }
      };
      byId('copy').onclick = async () => {
        const code = byId('code');
        try {
          await navigator.clipboard.writeText(code.value);
          status.textContent = 'Código copiado.';
        } catch {
          code.focus();
          code.select();
          status.textContent = 'El código está seleccionado. Cópialo con el teclado.';
        }
      };
    } else {
      byId('disconnect').hidden = false;
      const revoke = byId('revoke');
      revoke.onclick = async () => {
        revoke.disabled = true;
        try {
          const response = await fetch(provider + '/connection', { method: 'DELETE', headers });
          if (!response.ok) throw new Error();
          status.textContent = 'Acceso revocado.';
        } catch {
          revoke.disabled = false;
          status.textContent = 'No se pudo revocar el acceso. Inténtalo de nuevo.';
        }
      };
    }
  }

  initialize().catch(() => {
    status.textContent = 'No se pudo comprobar tu sesión. Recarga esta página.';
  });
})();
