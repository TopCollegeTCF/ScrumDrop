// Точка входа фронтенда. Порядок импорта важен только для разделов:
// каждый раздел при загрузке регистрируется в core/sections.js и подписывается на события,
// а маршрутизатор (app/router.js) вызывает их по имени.
import './ui/header.js';
import './ui/aurora.js';
import './ui/guides.js';

import { loadCatalog } from './features/catalog/catalog.js';
import './features/account/account.js';
import './features/account/auth.js';
import { renderAvatarOptions } from './features/account/profile.js';
import './features/account/top-up.js';
import './features/games/reaction.js';
import './features/skins/skins.js';
import './features/poker/poker.js';
import './features/slots/slots.js';
import './features/rocket/rocket.js';
import './features/admin/admin.js';
import './features/minedrop/minedrop.js';
import './features/flight/flight.js';

import { showPage } from './app/router.js';
import { loadSession, notifyAccountChanged, refreshAccount } from './core/session.js';

await Promise.all([loadCatalog(), loadSession()]);
await refreshAccount();
notifyAccountChanged();
renderAvatarOptions();
showPage();
