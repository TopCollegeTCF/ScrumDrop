// Каталог кейсов: загрузка и карточки. Открытие кейса — раздел skins.
import { api } from '../../core/api.js';
import { get } from '../../core/dom.js';
import { events } from '../../core/events.js';
import { coinWord, numberFormat } from '../../core/format.js';
import { section } from '../../core/sections.js';
import { state } from '../../core/store.js';

export async function loadCatalog() {
  try {
    state.cases = (await api('/cases')).cases;
  } catch (error) {
    get('cases').replaceChildren(Object.assign(document.createElement('p'), { className: 'muted', textContent: 'Не удалось загрузить каталог. ' + error.message }));
    return;
  }
  renderCatalog();
  events.emit('catalog:loaded', state.cases);
}

function renderCatalog() {
  const box = get('cases');
  box.replaceChildren();
  for (const item of state.cases) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'case';
    card.setAttribute('aria-haspopup', 'dialog');
    const img = document.createElement('img');
    img.src = item.image;
    img.alt = '';
    const label = document.createElement('strong');
    label.textContent = item.name;
    const price = document.createElement('span');
    price.className = 'case-price';
    price.textContent = `${numberFormat.format(item.price)} ${coinWord(item.price)}`;
    card.append(img, label, price);
    card.onpointermove = e => {
      if (e.pointerType === 'touch') return;
      const r = card.getBoundingClientRect();
      card.style.setProperty('--rx', (0.5 - (e.clientY - r.top) / r.height) * 8 + 'deg');
      card.style.setProperty('--ry', ((e.clientX - r.left) / r.width - 0.5) * 10 + 'deg');
    };
    card.onpointerleave = () => { card.style.removeProperty('--rx'); card.style.removeProperty('--ry'); };
    card.onclick = () => section('skins').openCase(item);
    box.append(card);
  }
}
