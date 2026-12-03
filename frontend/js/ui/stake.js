// Кнопки быстрого изменения ставки (×2, 1/2, +10…) — общие для покера, слотов и ракеты.
const choices = {
  double: ['×2', 'Удвоить ставку', 2, 0],
  half: ['1/2', 'Уменьшить ставку вдвое', 0.5, 0],
  add10: ['+10', 'Добавить 10 монет к ставке', 1, 10],
  add50: ['+50', 'Добавить 50 монет к ставке', 1, 50],
  add500: ['+500', 'Добавить 500 монет к ставке', 1, 500],
};

function buttons(disabled = false) {
  return Object.entries(choices).map(([key, [label, name]]) =>
    `<button type="button" data-stake="${key}" aria-label="${name}"${disabled ? ' disabled' : ''}>${label}</button>`).join('');
}

function adjust(value, key, min, max) {
  const [, , multiplier, addition] = choices[key];
  const amount = Math.floor((Number.isFinite(value) ? value : 0) * multiplier + addition);
  return Math.max(min, Math.min(max, amount));
}

export const stakeControls = Object.freeze({ buttons, adjust });
