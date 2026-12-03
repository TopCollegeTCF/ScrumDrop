// Реестр разделов сайта. Раздел регистрирует своё публичное API под именем,
// каркас и другие разделы обращаются к нему через section(name) — без прямых импортов
// и без глобальных переменных window.*.
//
//   skins   — openCase, showUpgrade, refreshInventory, inventoryCard
//   poker   — open, reset
//   slots   — route
//   rocket  — route
//   admin   — route
//   reaction — reset

const sections = new Map();

export function registerSection(name, api) {
  sections.set(name, Object.freeze(api));
}

export function section(name) {
  return sections.get(name);
}
