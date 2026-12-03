import { get } from './dom.js';

/** Строка уведомления под шапкой; пустой текст скрывает её. */
export function showNotice(text) {
  const notice = get('notice');
  notice.textContent = text || '';
  notice.hidden = !text;
}
