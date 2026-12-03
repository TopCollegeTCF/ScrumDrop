// Общее состояние сайта: текущий игрок, каталог кейсов, его инвентарь и история открытий.
// Меняется только через core/session.js и разделы аккаунта; после изменения — событие account:changed.

export const state = { user: null, cases: [], inventory: [], history: [] };
