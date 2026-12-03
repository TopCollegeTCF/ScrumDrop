// Настройки профиля: имя игрока и аватарка (обложка одного из кейсов).
import { api } from '../../core/api.js';
import { get } from '../../core/dom.js';
import { events } from '../../core/events.js';
import { notifyAccountChanged } from '../../core/session.js';
import { state } from '../../core/store.js';

const avatarCodes = ['prism', 'orbit', 'leaf', 'moon', 'eclipse'];

get('name-form').onsubmit = async event => {
  event.preventDefault();
  const input = get('nickname');
  const name = input.value.trim();
  if (!name) { input.setCustomValidity('Введите имя игрока'); input.reportValidity(); return; }
  try {
    state.user = (await api('/me', { method: 'PATCH', body: { displayName: name } })).user;
    notifyAccountChanged();
    get('saved').textContent = 'Имя сохранено';
  } catch (error) {
    get('saved').textContent = error.message;
  }
};
get('nickname').oninput = event => { event.target.setCustomValidity(''); get('saved').textContent = ''; };

export function renderAvatarOptions() {
  const box = get('avatar-options');
  box.replaceChildren();
  for (const code of avatarCodes) {
    const item = state.cases.find(c => c.code === code);
    if (!item) continue;
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'avatar';
    input.value = code;
    input.setAttribute('aria-label', item.name);
    input.checked = state.user?.avatar === code;
    const image = document.createElement('img');
    image.src = item.image;
    image.alt = '';
    input.onchange = async () => {
      get('avatar').src = item.image;
      try {
        state.user = (await api('/me', { method: 'PATCH', body: { avatar: code } })).user;
        get('saved').textContent = 'Аватарка сохранена';
      } catch (error) {
        get('saved').textContent = error.message;
      }
      notifyAccountChanged();
    };
    label.append(input, image);
    box.append(label);
  }
}

events.on('catalog:loaded', renderAvatarOptions);
