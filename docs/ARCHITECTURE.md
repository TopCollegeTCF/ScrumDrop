# Архитектура ScrumDrop

> Карта проекта: где что лежит и кто кого может импортировать. Обновлять при изменении структуры.
> Версия документа: 0.5.0.

## 1. Обзор

Сайт с кейсами, мини-играми, покером и казино на виртуальные монеты. Один процесс Node.js отдаёт и API (`/api`), и фронтенд.

- **Сервер** — Node.js 22.18+, TypeScript без сборки (Node запускает `.ts` напрямую), Express 5, PostgreSQL 16, Redis 7 (необязателен: только кэш и общий rate limit).
- **Фронтенд** — чистые JavaScript (ES-модули) и CSS, без сборщика.
- **Общий код** — движки мини-игр «Шахта» и «Полёт» в `shared/games`: один и тот же код считает результат на сервере и рисует игру в браузере.

```
ScrumDrop/
  server/        сервер: src/ (слои ниже), test/, package.json
  frontend/      сайт: index.html, css/, js/, assets/
  shared/games/  движки мини-игр, общие для сервера и браузера (сайт отдаёт их по адресу /shared)
  db/            миграции PostgreSQL, справочники (seed.sql), описание схемы
  docs/          документация, прототип и план спринта
  Dockerfile, docker-compose.yml
```

## 2. Сервер: слои и правила зависимостей

Стрелка «A → B» значит «A может импортировать B»:

```
main.ts / app.ts / scripts/   ← точки входа и сборка (composition root): им можно всё
  └─ api/             HTTP: Express-роутеры и middleware
       └─ application/    сценарии: транзакции, деньги, права, кэш
            ├─ domain/          чистые правила игр
            ├─ infrastructure/  PostgreSQL, Redis, миграции
            └─ core/            конфигурация, ошибки, валидация, шина событий
```

| Слой | Может импортировать | npm-пакеты | Чего в нём нет |
|---|---|---|---|
| `core/` | только `core` | `zod`, `node:*` | ничего не знает об остальном коде |
| `domain/` | `domain`, `core`, `shared/` | `node:crypto` | базы, HTTP, Redis, времени сервера |
| `infrastructure/` | `infrastructure`, `core` | `pg`, `redis`, `embedded-postgres` | бизнес-правил |
| `application/` | `application`, `domain`, `infrastructure`, `core`, `shared/` | `zod`, `bcryptjs`, `pg` | Express, `req`/`res` |
| `api/` | `api`, `application`, `domain`, `core` | `express`, `zod` | SQL и прямого доступа к базе/Redis |

Правила проверяет тест [`server/test/architecture.test.ts`](../server/test/architecture.test.ts): лишний импорт — красный `npm test`.

Жёсткие правила:

- **Деньги меняются только в `application/`** и только в транзакции вместе с записью в `transactions` (подробно — [db/README.md](../db/README.md)).
- **Роутер тонкий:** разобрать запрос zod-схемой → вызвать сценарий → отдать JSON. Ошибки — `AppError` из `core/errors.ts`, их превращает в ответ `api/middleware/errors.ts`.
- **Домен не знает о сервере:** случайность в нём — только криптостойкая (`node:crypto`), время приходит параметром (`now`), а «Шахта» и «Полёт» считают результат по seed — поэтому сервер может перепроверить игру, а тесты воспроизводимы.
- **Модули не дёргают друг друга ради побочных эффектов** — для этого есть шина событий (раздел 4).
- Единственные, кто «видит всех», — `app.ts` (собирает Express и подключает подписчиков шины) и `main.ts` (запуск процесса).

### Ключевые модули

| Папка | Что внутри |
|---|---|
| `core/config.ts` | настройки из окружения и `server/.env`, пути `frontendDir`, `sharedDir` |
| `core/errors.ts` | `AppError(status, code, message, details)` |
| `core/validation.ts` | `parse(schema, data)`, `requestIdSchema`, русские сообщения zod |
| `core/event-bus.ts` | `EventBus`, общая шина `events`, каталог событий `AppEvents` |
| `domain/poker/` | колода, оценка руки, движок холдема, боты, стол против ботов (`solo-session.ts`), комнаты (`room.ts`) |
| `domain/casino/` | слоты и ракета: таблицы выплат, генерация раундов |
| `domain/cases/drop.ts` | выбор предмета по весам |
| `domain/skins/variants.ts` | износ и StarTrack, шанс и бросок Апгрейдера |
| `infrastructure/` | пул PostgreSQL и `withTransaction`, Redis с безопасным fallback, миграции |
| `application/auth/` | учётные данные, сессии (в БД — только SHA-256 токена), регистрация, вход, бан при входе |
| `application/users/` | профиль, история игр, рекорд «Теста реакции» |
| `application/wallet/` | баланс, журнал, демо-пополнение |
| `application/cases/`, `catalog/`, `inventory/` | каталог (кэш в Redis), открытие кейсов, скины, инвентарь, продажа, Апгрейдер |
| `application/casino/` | общий учёт ставок (`bets.ts`), слоты, ракета, «Шахта», «Полёт» |
| `application/poker/` | стол против ботов и комнаты в PostgreSQL, серверные часы |
| `application/admin/` | доступ (`access.ts`), сводка, игроки, ленты, модерация (баланс, бан, роль), резервные копии, администраторы из настроек |
| `application/security/` | счётчик rate limit (Redis или память процесса) |
| `application/event-handlers.ts` | все подписки сервера на шину событий |
| `api/middleware/` | сессия из cookie, rate limit, 404 и обработчик ошибок |
| `api/routes/` | роутеры `/api/*` |

## 3. Фронтенд

Без сборки: `index.html` подключает один модуль `js/main.js`, остальное браузер загружает по `import`.

```
frontend/
  index.html
  css/        main.css (общие стили) + по файлу на раздел
  assets/     cases/ (обложки кейсов), skins/, guides/, mine/, rocket/
  js/
    main.js       точка входа: подключает разделы, загружает сессию и каталог, показывает страницу
    core/         api.js, session.js, store.js, events.js, sections.js, context.js, format.js, dom.js, notice.js
    ui/           шапка, фон «аврора», подсказки «Как играть», кнопки ставки
    features/     разделы: account, catalog, games, skins, poker, slots, rocket, minedrop, flight, admin
    app/router.js маршрутизация по location.hash
```

| Модуль | Может импортировать |
|---|---|
| `core/` | только `core` |
| `ui/` | `core`, `ui` |
| `features/<раздел>/` | `core`, `ui`, файлы своей папки, `/shared/games` |
| `app/` | `core`, `ui`, `features` |
| `main.js` | всё |

Разделы не импортируют друг друга. Если разделу нужен другой раздел (например, каталог открывает кейс, админ-панель рисует карточку предмета), он обращается к нему по имени через реестр `core/sections.js`: раздел при загрузке вызывает `registerSection('skins', { openCase, … })`, а остальные — `section('skins').openCase(box)`. О переменах разделы узнают из шины `core/events.js`.

`core/context.js` собирает в один объект (`SD`) всё, что разделам нужно чаще всего: `api`, `uuid`, `coins`, `showNotice`, `refreshAccount`, `openLogin`, `setBalance`, текущего игрока и инвентарь. Глобальных объектов в `window` нет — это тоже проверяет `architecture.test.ts`.

Адреса картинок кейсов (`cases/N.jpg`) хранятся в базе и в резервных копиях, поэтому сервер отдаёт `frontend/assets/cases` и по старому адресу `/cases/*`.

## 4. Каталог событий

### Сервер (`core/event-bus.ts`)

`emit` ждёт подписчиков по очереди; ошибка подписчика пишется в лог и не прерывает ни остальных, ни отправителя. Подписки собраны в `application/event-handlers.ts`.

| Событие | Кто отправляет | Данные | Кто слушает |
|---|---|---|---|
| `database:migrated` | `main.ts`, `scripts/migrate.ts` | — | сброс кэша каталога кейсов |
| `backup:restored` | `application/admin/backup.ts` | `{ createdAt, restoredBy, rows }` | сброс кэша каталога, запись в лог |
| `user:banned` | `application/admin/moderation.ts` | `{ userId, adminId, until }` | запись в лог |
| `user:unbanned` | `application/admin/moderation.ts` | `{ userId, adminId }` | запись в лог |
| `balance:adjusted` | `application/admin/moderation.ts` | `{ userId, adminId, amount, balance }` | запись в лог |

### Фронтенд (`js/core/events.js`)

| Событие | Кто отправляет | Данные | Кто слушает |
|---|---|---|---|
| `account:changed` | `core/session.js` | `state` | шапка, кабинет, «Тест реакции» |
| `user:changed` | `core/session.js` | игрок или `null` | Апгрейдер, покер, слоты, ракета, админ-панель |
| `session:expired` | `core/api.js` (ответ 401) | — | `core/session.js` → выход с сообщением |
| `session:ended` | `core/session.js` | — | маршрутизатор: показать страницу заново |
| `catalog:loaded` | каталог | `state.cases` | настройки профиля (выбор аватарки) |
| `route:changed` | маршрутизатор | `{ hash, activity, inAccount }` | пополнение (закрыть диалог), «Тест реакции» (сброс) |
| `games:switched` | переключатель мини-игр | — | «Шахта», «Полёт» |

## 5. Тесты

| Папка | Что проверяет |
|---|---|
| `server/test/api/` | интеграционные тесты API на временной базе PostgreSQL |
| `server/test/domain/poker/` | движок покера, оценка рук, комнаты — без базы |
| `server/test/core/` | шина событий |
| `server/test/architecture.test.ts` | правила слоёв сервера и модулей фронтенда |

`npm test` в `server/` (нужен PostgreSQL: `TEST_DATABASE_URL` или `npm run db:local`).

## 6. Как добавить новое

- **Новая игра на ставки:** правила — `domain/casino/<игра>.ts` (или `shared/games`, если их же рисует браузер); сценарий со ставкой — `application/casino/<игра>-service.ts` через `bets.ts`; роутер — `api/routes/<игра>.ts`, подключить в `app.ts`; раздел — `frontend/js/features/<игра>/`, подключить в `js/main.js`, вызвать из `app/router.js` через `section('<игра>')`.
- **Новая реакция на событие:** подписка в `application/event-handlers.ts` (сервер) или в модуле раздела (фронтенд); новое событие — сначала в каталог (`AppEvents` и этот документ).
- **Новая таблица или колонка:** новая миграция `db/migrations/0NN_*.sql`. Учтите, что резервная копия восстанавливается только в базу с тем же набором миграций.
