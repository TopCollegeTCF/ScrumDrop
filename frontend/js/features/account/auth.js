// Вход, регистрация и выход.
import { api } from '../../core/api.js';
import { get } from '../../core/dom.js';
import { showNotice } from '../../core/notice.js';
import { section } from '../../core/sections.js';
import { refreshAccount, rememberReturn, signedOut, takeReturn } from '../../core/session.js';
import { state } from '../../core/store.js';

function fieldInput(form, field) {
  return field ? form.querySelector('[name="' + field + '"]') : null;
}

async function submitAuth(form, errorBox, path, body) {
  const button = form.querySelector('button');
  errorBox.textContent = '';
  button.disabled = true;
  try {
    const data = await api(path, { method: 'POST', body });
    state.user = data.user;
    form.reset();
    showNotice('');
    await refreshAccount();
    const target = takeReturn();
    location.hash = target?.hash || '#account';
    const box = target?.caseCode && state.cases.find(c => c.code === target.caseCode);
    if (box) section('skins').openCase(box);
  } catch (error) {
    errorBox.textContent = error.message;
    fieldInput(form, error.details?.field)?.focus();
  } finally {
    button.disabled = false;
  }
}

get('login-form').onsubmit = event => {
  event.preventDefault();
  submitAuth(event.target, get('login-error'), '/auth/login', {
    login: get('login-name').value.trim(),
    password: get('login-password').value,
  });
};

get('register-form').onsubmit = event => {
  event.preventDefault();
  submitAuth(event.target, get('register-error'), '/auth/register', {
    username: get('reg-username').value.trim(),
    email: get('reg-email').value.trim(),
    password: get('reg-password').value,
  });
};

get('logout').onclick = async () => {
  try {
    await api('/auth/logout', { method: 'POST' });
  } catch (error) {
    showNotice(error.message);
    return;
  }
  rememberReturn(null);
  history.replaceState(null, '', '#catalog');
  signedOut();
};

