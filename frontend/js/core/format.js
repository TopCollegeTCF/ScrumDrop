// Форматирование чисел, дат и слова «монета» по-русски.

export const numberFormat = new Intl.NumberFormat('ru-RU');
export const dateFormat = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

export const coinWord = n => plural(n, 'монета', 'монеты', 'монет');
export const coins = n => n + ' ' + coinWord(n);
