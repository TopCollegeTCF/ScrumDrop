// Запросы к серверному API (/api). Ошибки сервера приходят как ApiError с кодом и деталями.
import { events } from './events.js';
import { state } from './store.js';

/** Адрес API — для запросов, которые отдают или принимают файлы, а не JSON. */
export const apiBase = document.querySelector('meta[name="scrumdrop-api"]')?.content || '/api';

export class ApiError extends Error {
  constructor(message, status, code, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function api(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(apiBase + path, {
      method,
      credentials: 'include',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Сервер недоступен. Проверьте подключение и попробуйте ещё раз.', 0, 'network_error');
  }
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const error = data?.error;
    if (response.status === 401 && state.user && !path.startsWith('/auth/')) events.emit('session:expired');
    throw new ApiError(error?.message || 'Ошибка сервера (' + response.status + ')', response.status, error?.code, error?.details);
  }
  return data;
}

/** crypto.randomUUID есть только на https/localhost; при входе по IP из локальной сети — запасной вариант. */
export function uuid() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}
