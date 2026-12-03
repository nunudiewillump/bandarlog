(() => {
  const error = document.querySelector('[data-entry-error]');
  const showError = (cause) => {
    error.textContent = cause.message || 'No se pudo completar el acceso. Inténtalo de nuevo.';
  };
  async function api(path, data) {
    const response = await fetch('/api/entry/' + path, data ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    } : {});
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const failure = new Error(result.error || 'El acceso no está disponible. Inténtalo de nuevo.');
      failure.retryAfter = result.retryAfter;
      throw failure;
    }
    return result;
  }
  function navigate(result) {
    if (result.destination !== '/tus-grupos' && !/^\/g\/[a-f0-9]{32}\/$/.test(result.destination))
      throw new Error('No se pudo abrir el grupo. Vuelve a iniciar sesión.');
    window.location.assign(result.destination);
  }
  const picker = document.querySelector('[data-group-picker]');
  if (picker) {
    const list = picker.querySelector('[data-groups]');
    const status = picker.querySelector('[data-groups-status]');
    api('groups').then(({ groups }) => {
      for (const group of groups) {
        const item = document.createElement('li');
        const button = document.createElement('button');
        const name = document.createElement('span');
        const action = document.createElement('span');
        name.textContent = group.name;
        action.textContent = 'Entrar';
        action.className = 'public-group-action';
        button.type = 'button';
        button.append(name, action);
        button.addEventListener('click', async () => {
          error.textContent = '';
          for (const choice of list.querySelectorAll('button')) choice.disabled = true;
          try {
            navigate(await api('choose', { group: group.id }));
          } catch (cause) {
            showError(cause);
            for (const choice of list.querySelectorAll('button')) choice.disabled = false;
          }
        });
        item.append(button);
        list.append(item);
      }
    }).catch(showError).finally(() => { status.textContent = ''; });
    return;
  }
  const root = document.querySelector('[data-group-entry]');
  if (!root) return;
  const emailForm = root.querySelector('[data-email-form]');
  const codeForm = root.querySelector('[data-code-form]');
  const resend = root.querySelector('[data-resend]');
  const changeEmail = root.querySelector('[data-change-email]');
  let email, challenge, timer;
  let busy = false;
  function cooldown(seconds) {
    clearInterval(timer);
    const deadline = Date.now() + seconds * 1000;
    function update() {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      resend.disabled = left > 0;
      resend.textContent = left ? 'Reenviar en ' + left + ' s' : 'Reenviar código';
      if (!left) clearInterval(timer);
    }
    timer = setInterval(update, 1000);
    update();
  }
  async function act(form, action) {
    if (busy) return;
    busy = true;
    const submit = form.querySelector('button:not([type=button])');
    submit.disabled = true;
    changeEmail.disabled = true;
    error.textContent = '';
    try { await action(); } catch (cause) { showError(cause); } finally {
      busy = false;
      submit.disabled = false;
      changeEmail.disabled = false;
    }
  }
  async function request() {
    try {
      ({ challenge } = await api('code/request', { email }));
    } catch (cause) {
      if (challenge && cause.retryAfter) cooldown(cause.retryAfter);
      throw cause;
    }
    root.querySelector('[data-code-address]').textContent =
      'Si tienes acceso con ' + email + ', recibirás un código de acceso.';
    emailForm.hidden = true;
    codeForm.hidden = false;
    codeForm.elements.code.value = '';
    codeForm.elements.code.focus();
    cooldown(60);
  }
  emailForm.addEventListener('submit', (event) => {
    event.preventDefault();
    email = emailForm.elements.email.value.trim().toLowerCase();
    void act(emailForm, request);
  });
  codeForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void act(codeForm, async () => navigate(await api('code/verify', {
      challenge, code: codeForm.elements.code.value,
    })));
  });
  resend.addEventListener('click', () => void act(codeForm, request));
  changeEmail.addEventListener('click', () => {
    clearInterval(timer);
    challenge = undefined;
    codeForm.hidden = true;
    emailForm.hidden = false;
    error.textContent = '';
    emailForm.elements.email.focus();
  });
  if (new URLSearchParams(location.search).has('error'))
    error.textContent = 'No se ha podido entrar con Google. Accede con el código de tu correo.';
  api('config').then(({ googleEnabled }) => {
    if (googleEnabled) root.querySelector('[data-google]').hidden = false;
  }).catch(() => {});
})();
