# Сервер ScrumDrop

Node.js + Express + PostgreSQL + Redis. Сервер отдаёт фронтенд из [`frontend/`](../frontend) и API по адресу `/api`.
Баланс, коллекция, история, имя, аватарка и покерный стол игрока хранятся в базе, а не в браузере.
Redis используется только для ускорения: общий для всех процессов rate limit и кэш каталога кейсов. Источник истины — PostgreSQL.

## Запуск

Нужен Node.js 22.18 или новее: TypeScript запускается напрямую, без сборки.

```powershell
cd server
npm install
```

**1. База данных** — один из вариантов:

```powershell
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d postgres redis
```

Это команда из корня проекта: поднимает только PostgreSQL и Redis и открывает их порты для сервера на вашем компьютере. (Просто `docker compose up -d --build` запускает весь сайт в Docker, включая сервер, — так он работает на хостинге.) Без Docker можно запустить локальный PostgreSQL 16 в отдельном терминале:

```powershell
npm run db:local
```

`db:local` хранит данные в `server/.pgdata` и останавливается по Ctrl+C. Redis в этом режиме можно не запускать: сервер продолжит работать, но лимиты запросов будут локальными для процесса, а каталог будет читаться из PostgreSQL. Адрес Redis задаётся переменной `REDIS_URL` (по умолчанию `redis://localhost:6379`), время жизни кэша каталога — `CACHE_TTL_SECONDS` (по умолчанию 60 секунд).

**2. Сервер:**

```powershell
npm run dev
```

Откройте http://localhost:3000. При старте сервер сам применяет миграции и справочники.
Чтобы открыть сайт с телефона в той же сети, используйте `http://<IP компьютера>:3000`.

Настройки — в `server/.env`, образец в [`.env.example`](.env.example). По умолчанию подходит строка подключения из `docker-compose.yml`.

**В Docker и на хостинге.** `Dockerfile` в корне собирает сайт (Node.js 22, только рабочие зависимости), `docker-compose.yml` запускает его вместе с PostgreSQL и Redis: сервис `app` слушает порт 3000, к базе обращается по имени `postgres`, к Redis — `redis`. При старте сервер ждёт базу до `DB_WAIT_SECONDS` секунд (по умолчанию 60). За прокси хостинга включён `TRUST_PROXY=1`: сервер берёт настоящий IP посетителя и публичный адрес сайта из заголовков `X-Forwarded-*`. В production по умолчанию выключено демо-пополнение монет — в `docker-compose.yml` оно включено явно (`DEMO_TOP_UP`).

| Команда | Что делает |
|---|---|
| `npm run dev` | Сервер с перезапуском при изменении кода |
| `npm start` | Сервер без перезапуска |
| `npm run db:local` | PostgreSQL без Docker |
| `npm run db:migrate` | Только применить миграции и сиды |
| `npm run admin -- <команда>` | Создать администратора, выдать или снять права (см. «Администраторы») |
| `npm test` | Интеграционные тесты API на временной базе, тесты движка покера, шины событий и правил слоёв |
| `npm run typecheck` | Проверка типов TypeScript |

Тесты создают отдельную базу `scrumdrop_test_*` на том же сервере PostgreSQL и удаляют её после прогона, рабочие данные не трогают.

## Как устроено

Код разложен по слоям — подробно, с правилами зависимостей и каталогом событий, в [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md).

```
server/src/
  main.ts           запуск: ожидание базы → миграции → событие database:migrated → администраторы → HTTP-сервер
  app.ts            точка сборки (composition root): Express, заголовки безопасности, /api, статика, подписки на события
  core/             общее для всех слоёв, без зависимостей от остального кода
    config.ts         настройки из окружения и server/.env
    errors.ts         AppError — ошибка с HTTP-статусом и кодом для клиента
    validation.ts     parse() для zod-схем, requestIdSchema, сообщения zod по-русски
    event-bus.ts      шина событий и каталог событий AppEvents
  domain/           правила игры — чистые функции, без базы, HTTP и Redis
    poker/            колода, оценка руки, движок холдема, боты, стол против ботов, комнаты
    casino/           слоты и ракета: таблицы выплат и генерация раундов
    cases/drop.ts     выбор предмета по весам
    skins/variants.ts состояние (износ) и StarTrack, шанс и бросок Апгрейдера
  infrastructure/   внешние системы
    db.ts             пул PostgreSQL и withTransaction
    redis.ts          необязательный Redis: кэш каталога и счётчики rate limit
    migrate.ts        применение db/migrations/*.sql и db/seed.sql
  application/      сценарии: транзакции, деньги, проверки прав; не знают про Express
    auth/             учётные данные, сессии (в БД — только SHA-256 токена), регистрация и вход
    users/            профиль игрока, история игр, рекорд «Теста реакции»
    wallet/           баланс, журнал, демо-пополнение
    cases/            каталог (кэш в Redis) и открытие кейсов
    catalog/          скины и их варианты
    inventory/        коллекция, продажа, Апгрейдер, история открытий
    casino/           ставки (bets.ts), слоты, ракета, «Шахта», «Полёт»
    poker/            стол против ботов и комнаты в PostgreSQL, серверные часы
    admin/            админ-панель: доступ, сводка, игроки, ленты, модерация, резервные копии, администраторы из настроек
    security/         счётчик rate limit (Redis или память процесса)
    event-handlers.ts реакции на события шины (сброс кэша каталога и т.п.)
  api/              HTTP: тонкие обработчики Express — разбор запроса, вызов сценария, ответ
    middleware/       сессия из cookie, rate limit, 404 и обработчик ошибок
    routes/           auth, profile, cases, inventory, wallet, casino, flight, minedrop, poker, admin, backup
  scripts/          консольные команды: npm run admin, db:migrate, db:local
```

Движки мини-игр «Шахта» и «Полёт» лежат в [`shared/games`](../shared/games): один и тот же код считает результат на сервере и рисует игру в браузере.

Движок покера (`domain/poker/engine.ts`, `evaluator.ts`, `bot.ts`) и логика комнат (`domain/poker/room.ts`) — чистые функции без БД и HTTP, их проверяют тесты в `test/domain/poker/`. Тесты API — в `test/api/`, тест `test/architecture.test.ts` следит, чтобы слои импортировали только разрешённое.

Правила работы с деньгами те же, что в [db/README.md](../db/README.md): баланс меняется только в транзакции БД вместе с записью в `transactions`, списание условное (`balance >= price`), повтор запроса с тем же `requestId` не списывает монеты второй раз.

## API

Все ответы — JSON. Ошибка выглядит так:

```json
{ "error": { "code": "insufficient_funds", "message": "Недостаточно монет. Для открытия нужно 30.", "details": { "price": 30, "balance": 10 } } }
```

`message` можно показывать пользователю как есть. Если ошибка относится к полю формы, в `details.field` будет его имя.

Вход хранится в cookie `sd_session` (HttpOnly, SameSite=Lax). Фронтенду достаточно `fetch(..., { credentials: 'include' })`. 🔒 — нужен вход, иначе `401`. 🛡 — нужен вход администратора, иначе `401` или `403`.

### Аккаунт

| Метод | Путь | Тело | Ответ |
|---|---|---|---|
| GET | `/api/auth/session` | — | `{ user }` или `{ user: null }` для гостя |
| POST | `/api/auth/register` | `{ username, email, password }` | `201 { user }` + cookie; новому игроку 100 монет |
| POST | `/api/auth/login` | `{ login, password }` (логин или почта) | `{ user }` + cookie; заблокированному — `403 account_banned` (срок и причина в `details`) |
| POST | `/api/auth/logout` | — | `204` |
| GET 🔒 | `/api/me` | — | `{ user }` |
| PATCH 🔒 | `/api/me` | `{ displayName?, avatar? }` (avatar — код кейса) | `{ user }` |

`user`:

```json
{
  "id": 1, "username": "demo", "email": "demo@example.com", "displayName": "demo",
  "avatar": "prism", "avatarImage": "cases/5.jpg", "balance": 70, "role": "user",
  "reactionBestMs": null, "createdAt": "2026-11-27T12:00:00.000Z",
  "stats": { "opened": 1, "uniqueItems": 1 }
}
```

Ограничения: логин 3–32 символа (буквы, цифры, `.`, `-`, `_`), уникален без учёта регистра; пароль от 8 символов; почта уникальна. Ошибки: `409 username_taken`, `409 email_taken`, `401 invalid_credentials`, `429 too_many_requests`.

### Кейсы

| Метод | Путь | Тело | Ответ |
|---|---|---|---|
| GET | `/api/cases` | — | `{ cases: [{ code, name, price, image, items: [{ code, name, model, image, rarity, chance }] }] }` |
| GET | `/api/cases/:code` | — | `{ case }` |
| POST 🔒 | `/api/cases/:code/open` | `{ requestId, count? }`, от 1 до 5 открытий | `201 { opening, openings, reelItems, balance, repeated: false }` |

Каталог (`GET /api/cases` и `GET /api/cases/:code`) кэшируется в Redis на `CACHE_TTL_SECONDS` секунд; после миграций и при старте сервера кэш сбрасывается. Открытие кейса всегда читает актуальные цену и состав из PostgreSQL и не зависит от кэша.

Каждое открытие в `openings` содержит цену, время, кейс и выданный вариант предмета. У варианта есть состояние, цена и метка StarTrack. `opening` содержит первый результат, а `reelItems` используется для анимации.

Одна серия списывается целиком. Повтор с тем же `requestId` возвращает `200` с прежними результатами и `repeated: true`. Ошибки включают `404 case_not_found`, `402 insufficient_funds` и `409 request_id_reused` при изменении кейса или размера серии.

### Коллекция и история

| Метод | Путь | Ответ |
|---|---|---|
| GET 🔒 | `/api/inventory` | `{ items: [{ id, item, case, upgradeLevel, canUpgrade, acquiredAt }], summary: [{ code, name, rarity, upgradeLevel, count }] }` |
| POST 🔒 | `/api/inventory/:id/sell` | Принимает `{ requestId }`. Возвращает `{ price, item, balance, repeated }`. |
| POST 🔒 | `/api/inventory/sell` | Продажа нескольких скинов одной операцией. Принимает `{ requestId, inventoryItemIds }` (до 5 разных id) или `{ requestId, throughId }` — все предметы игрока с id не больше `throughId`, полученные позже не продаются. Возвращает `{ price, soldIds, balance, repeated }`. |
| GET 🔒 | `/api/upgrader/catalog` | `{ variants }`, каталог целей для Апгрейдера |
| POST 🔒 | `/api/upgrader` | Принимает `{ sourceIds, variantCode, requestId, coinAmount? }` с 1–6 предметами. Возвращает `{ won, roll, chanceBps, coinAmount, target, inventoryItemId, balance, repeated }`. |
| GET 🔒 | `/api/history?limit=50&before=<id>` | `{ openings: [opening], nextBefore }`, новые сверху |

Апгрейдер рассчитывает шанс по стоимости предметов, добавленным монетам и цене цели. `chanceBps` задан в сотых долях процента, допустимый шанс от 1% до 85%. Предметы и добавленные монеты расходуются при любом исходе. Повтор с тем же `requestId` возвращает исход операции без повторного списания.

### Кошелёк

| Метод | Путь | Тело | Ответ |
|---|---|---|---|
| GET 🔒 | `/api/wallet` | — | `{ balance, topUp: { enabled, max, presets }, transactions }`; у операций `caseName` или `gameName` |
| POST 🔒 | `/api/wallet/top-up` | `{ amount, requestId }` | `201 { balance, transaction, repeated }` |
| GET 🔒 | `/api/wallet/top-ups` | — | `{ items: [{ id, source: top_up\|admin, amount, balanceAfter, createdAt }] }` — история пополнений и начислений администратора, новые сверху |

Пополнение — **демо**: начисляет виртуальные монеты без карты и платежей. Включается `DEMO_TOP_UP=true` (по умолчанию включено везде, кроме `NODE_ENV=production`), сумма за раз — до `TOP_UP_MAX`. Когда появится настоящий платёжный провайдер, начисление нужно перенести в обработчик его подтверждения (webhook), а этот метод выключить.

### Мини-игра

| Метод | Путь | Тело | Ответ |
|---|---|---|---|
| POST 🔒 | `/api/games/reaction` | `{ timeMs }` | `{ timeMs, bestMs, isRecord }` |

### Покер

Техасский холдем (No-Limit) против 1–5 ботов, блайнды 1/2. Фишки за столом — те же монеты, что на балансе: бай-ин списывается при посадке, а когда игрок встаёт, все фишки со стола возвращаются на баланс. Если закрыть вкладку, стол не пропадёт: при следующем заходе игрок вернётся к нему.

| Метод | Путь | Тело | Ответ |
|---|---|---|---|
| GET 🔒 | `/api/poker/config` | — | `{ playerName, balance, minBuyIn, maxBuyIn, smallBlind, bigBlind, maxBots, isActive, bots }` |
| GET 🔒 | `/api/poker/state` | — | `TableResponse` — текущий стол или `session: null` |
| POST 🔒 | `/api/poker/sit` | `{ buyIn, bots, requestId }` | `201 TableResponse`; повтор `requestId` — `200` и `repeated: true` |
| POST 🔒 | `/api/poker/action` | `{ type: "fold" \| "check" \| "call" \| "raise" \| "allin", amount? }` | `TableResponse` |
| POST 🔒 | `/api/poker/next-hand` | — | `TableResponse` |
| POST 🔒 | `/api/poker/leave` | — | `TableResponse` с `closed: { reason, cashOut, profit }` |
| GET 🔒 | `/api/poker/history?limit=12` | — | `{ hands: [{ handNo, holeCards, board, pot, invested, won, summary, createdAt }] }` |

`TableResponse`: `{ balance, session: { id, buyIn, stats, view } | null, frames, closed }`. `balance` — монеты вне стола. `view` — стол глазами игрока: карты ботов скрыты до вскрытия, колоды в ответе нет. `frames` — промежуточные состояния после каждого хода бота, клиент показывает их по очереди. `amount` у `raise` — «рейз до», то есть итоговая ставка игрока на улице. Карта — строка из ранга и масти: `As` — туз пик, `Td` — десятка бубен.

Когда у игрока кончаются фишки, сессия закрывается сама: в ответе `closed.reason = "bust"`, а `session` ещё содержит последнюю раздачу.

Ошибки: `400 invalid_buy_in` (бай-ин вне `games.min_bet…max_bet`), `402 insufficient_funds`, `409 already_seated`, `404 not_seated`, `400 invalid_move` (ход не по правилам, сообщение объясняет почему), `409 hand_in_progress`, `403 game_disabled` (покер выключен в `games.is_active`; встать из-за стола можно и тогда).

Если игрок сидит в комнате (общий стол), `GET /api/poker/state` возвращает ещё `roomId` — клиент открывает комнату.

### Покер: комнаты (общие столы)

Стол на 2–8 мест для нескольких живых игроков и ботов. Создатель садится первым и становится владельцем: он может добавить место или бота (в том числе посреди игры) и убрать бота. Остальные открывают комнату из списка — сначала как зрители, — и садятся на свободное место со своим бай-ином. Игрок сидит только за одним столом сразу (с ботами или в комнате).

Игру ведёт сервер:

- раздача начинается сама, когда за столом хотя бы двое с фишками и среди них есть человек; пауза перед первой раздачей — 2 с, между раздачами — 5 с;
- боты ходят с паузой около секунды; живому игроку на ход 30 с, потом сервер делает чек или фолд; после двух пропусков подряд игрок «отходит» и не получает карты, пока не нажмёт «Вернуться», а через 10 минут отсутствия встаёт из-за стола сам;
- севший посреди раздачи получает карты со следующей;
- встать можно в любой момент: между раздачами фишки возвращаются сразу, посреди раздачи карты сбрасываются, а фишки вернутся, когда раздача закончится (`left.pending = true`); проигравший все фишки встаёт сам;
- владелец ушёл — права переходят следующему игроку; ушёл последний человек — комната закрывается.

Серверные часы (`startPokerRoomsClock`, запускаются в `main.ts`) продвигают игру, даже если никто не опрашивает сервер, а каждый запрос к комнате сначала доводит её до текущего момента. Клиент опрашивает `GET /api/poker/rooms/:id?since=<version>` раз в секунду: если стол не менялся, ответ — `204` без тела. Таймеры клиент считает по `serverNow` — часам сервера.

| Метод | Путь | Тело / параметры | Ответ |
|---|---|---|---|
| GET 🔒 | `/api/poker/rooms` | — | `{ balance, playerName, rules, currentRoomId, soloSeated, rooms: [{ id, name, owner, seats, players, bots, free, handNo, playing, names }] }` |
| POST 🔒 | `/api/poker/rooms` | `{ name?, seats, bots, buyIn, requestId }` | `201 RoomResponse`; повтор `requestId` — `200`, `repeated: true` |
| GET 🔒 | `/api/poker/rooms/:id` | `?since=<version>` | `RoomResponse` или `204` |
| POST 🔒 | `/api/poker/rooms/:id/join` | `{ seat?, buyIn, requestId }` | `201 RoomResponse` |
| POST 🔒 | `/api/poker/rooms/:id/action` | `{ type, amount? }` — как у стола с ботами | `RoomResponse` |
| POST 🔒 | `/api/poker/rooms/:id/away` | `{ away: true \| false }` | `RoomResponse` |
| POST 🔒 | `/api/poker/rooms/:id/leave` | — | `RoomResponse` + `left: { pending, cashOut, profit }` |
| POST 🔒 | `/api/poker/rooms/:id/seats` | — (владелец) | `RoomResponse` |
| POST 🔒 | `/api/poker/rooms/:id/bots` | `{ seat? }` (владелец) | `RoomResponse` |
| DELETE 🔒 | `/api/poker/rooms/:id/bots/:seat` | — (владелец) | `RoomResponse` |

`RoomResponse`: `{ balance, serverNow, room: { id, name, version, ownerId, isOwner, closed, rules, view, seats, you, turn, nextHandAt, waiting } }`. `view` — стол глазами игрока, как у стола с ботами (у зрителя `you = null`, чужие карты скрыты до вскрытия). `seats[i]` — что на месте: `empty`, `bot` (`name`, `style`, `leaving`) или `player` (`name`, `isYou`, `isOwner`, `away`, `leaving`). `turn` — чей ход и `deadline` для живого игрока (мс по часам сервера), `nextHandAt` — когда начнётся следующая раздача, `waiting` — раздача не начнётся, пока не хватает игроков.

Ошибки: `404 room_not_found`, `409 room_closed`, `409 room_full`, `409 seat_taken`, `409 already_seated`, `409 not_your_turn`, `404 not_seated`, `403 not_owner`, `409 max_seats`, `404 bot_not_found`, `400 invalid_move`, `402 insufficient_funds`, `403 game_disabled`.

Деньги идут тем же путём, что за столом с ботами: при посадке — `bets` (`bet_data.kind = "poker_room"`) и `transactions('bet')`, при уходе — `transactions('win')` и `payout` в ставке. Каждая сыгранная раздача пишется в `poker_hands` каждому живому участнику и видна в «Истории игр». Фишки, выигранные ботами, остаются у ботов и уходят вместе с ними — как и за столом с ботами.

### Админ-панель

Раздел сайта `#admin` (ссылка «Админка» в шапке видна только администраторам): сводка по игрокам, пополнениям и играм, поиск игроков, карточка игрока с историей, ленты всех операций и ставок, журнал действий администраторов, начисление и списание монет.

**Первый администратор** создаётся из консоли — в панели права выдаёт уже существующий администратор:

```powershell
cd server
npm run admin -- create admin admin@scrumdrop.local          # пароль сгенерируется и будет показан один раз
npm run admin -- create admin admin@scrumdrop.local --password "свой-пароль"
npm run admin -- promote alice                               # сделать администратором существующего игрока
npm run admin -- demote alice
npm run admin -- main bob                                     # передать статус главного администратора
npm run admin -- list
```

**Без консоли (хостинг)** — три способа, можно все сразу:

- **секреты** `ADMIN_USERNAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`: при каждом старте сервера, после миграций, создаётся аккаунт администратора с этими данными — регистрироваться заранее не нужно. Если такой администратор уже есть, сервер сверяет его пароль с секретом: новое значение `ADMIN_PASSWORD` заменяет старый пароль и закрывает все входы этого аккаунта. Логин и почта проверяются по тем же правилам, что при регистрации; если чего-то не хватает или пароль короче 8 символов, сайт всё равно запустится, а причина будет в логе. Обычного игрока, который уже занял этот логин или почту, сервер администратором не делает — только пишет об этом в лог (свой аккаунт добавьте в `ADMIN_USERS`);
- **файл** `ADMINS_FILE` (в Docker — `/data/admins.txt` в томе `scrumdrop_data`; на netrun — загрузить во вкладке «Данные»): по логину или почте на строку, `#` — комментарий. Сервер проверяет файл каждые 15 секунд и применяет новый или изменённый без перезапуска, итог пишет рядом в `admins-status.txt`;
- **настройка** `ADMIN_USERS` (на хостинге — секрет): логины или почты через запятую, применяется при каждом старте сервера.

Каждая выдача прав записывается в журнал администраторов, а итог — в лог сервера (пароль в лог не попадает). Через файл и `ADMIN_USERS` права получают только аккаунты, существовавшие в момент применения, — иначе незанятый логин из списка мог бы занять кто угодно. Порядок для них: зарегистрироваться → загрузить файл или задать секрет. Снять права у аккаунта из этих списков можно, только убрав его оттуда: иначе при следующем применении он снова станет администратором. То же с `ADMIN_USERNAME`: пока секреты заданы, этот аккаунт остаётся администратором с паролем из секрета.

**Главный администратор** (`users.is_main_admin`, миграция 015) — первый администратор проекта: аккаунт из секретов `ADMIN_USERNAME`, созданный при первом запуске, а если секретов нет — первый, кто получил права через `ADMIN_USERS`, `admins.txt` или `npm run admin`. Он всегда один. Снять с него права нельзя: админ-панель отвечает `403 main_admin_protected`, команда `demote` отказывает, а ограничение `users_main_admin_is_admin` не даст сделать это и прямым запросом к базе. Передать статус другому администратору — только из консоли: `npm run admin -- main <логин или почта>` (прежний главный остаётся обычным администратором). Для уже работающего сайта миграция назначает главным аккаунт, созданный из секретов `ADMIN_USERNAME`, а если такого нет — администратора с наименьшим id.

Все методы ниже требуют роли `admin`: гость получает `401`, обычный игрок — `403 admin_only`. Роль проверяется по базе на каждый запрос, поэтому снятие прав действует сразу. Ленты отдают `{ items, hasMore }`; параметры `limit` (1…200, по умолчанию 50) и `offset`.

| Метод | Путь | Тело / параметры | Ответ |
|---|---|---|---|
| GET 🛡 | `/api/admin/stats` | — | `{ users, topUps, signupBonusSum, adminAdjust, cases, games: [{ code, name, bets, players, staked, paidOut, pending }] }` |
| GET 🛡 | `/api/admin/users` | `?q=&role=user\|admin&status=banned\|active&sort=created\|balance\|top_ups\|last_login` | `{ total, users: [{ id, username, email, displayName, role, isMainAdmin, banned, balance, topUpSum, bets, openings, createdAt, lastLoginAt }] }` |
| GET 🛡 | `/api/admin/users/:id` | — | `{ user: { …, ban, stats, activeSessions, ledgerOk }, transactions, bets, actions, inventory: { items, count, value } }` |
| POST 🛡 | `/api/admin/users/:id/balance` | `{ amount, reason, requestId }` — `amount > 0` начислить, `< 0` списать | `201 { balance, transaction, repeated: false }` |
| PATCH 🛡 | `/api/admin/users/:id/role` | `{ role: "user" \| "admin", reason? }` | `{ changed, user }` |
| POST 🛡 | `/api/admin/users/:id/ban` | `{ days?: 1…3650 \| null, reason? }` — без `days` или `null` — навсегда | `{ user }` |
| POST 🛡 | `/api/admin/users/:id/unban` | `{ reason? }` | `{ user }` |
| GET 🛡 | `/api/admin/transactions` | `?type=top_up\|admin_adjust\|…&userId=` | `{ items: [{ id, user, type, amount, balanceAfter, caseName, game, admin }], hasMore }` |
| GET 🛡 | `/api/admin/bets` | `?game=&status=pending\|won\|lost\|void&userId=` | `{ items: [{ id, user, game, amount, payout, status, createdAt }], hasMore }` |
| GET 🛡 | `/api/admin/actions` | `?userId=` | `{ items: [{ id, action, amount, reason, details, admin, target, createdAt }], hasMore }` |

Изменение баланса: только обычным игрокам (`403 target_not_player` для администраторов, в том числе себе); причина необязательна (до 200 символов; пустая — `NULL` в журнале); начислить за раз можно не больше `ADMIN_ADJUST_MAX` монет (по умолчанию 100 000), списать — любую сумму: если она больше баланса, списывается весь баланс до нуля (в ответе `transaction.amount` — фактически списано, `requested` — запрошено), при нулевом балансе — `409 balance_empty`. Повтор того же `requestId` возвращает `200` и `repeated: true` без второй операции, тот же `requestId` с другой суммой — `409 request_id_reused`. Свою роль изменить нельзя (`409 own_role`), снять права с главного администратора — тоже (`403 main_admin_protected`). Заблокированного игрока нельзя сделать администратором (`409 user_banned`). В карточке и списке игроков у главного администратора `isMainAdmin: true`.

**Бан** (миграция 016): только обычным игрокам (`403 target_not_player` — сначала снимите права администратора; себя — `409 own_ban`), на 1–3650 дней или навсегда, причина необязательна (до 200 символов) — её увидит игрок при входе. Все сессии игрока удаляются сразу; пока бан действует, вход отвечает `403 account_banned` (о бане сообщается только после верного пароля), а старые cookie не работают. Временный бан заканчивается сам; `unban` снимает и действующий, и истёкший. Бан и разбан пишутся в журнал администраторов (`ban` / `unban`). Главного администратора база заблокировать не даст (ограничение `users_main_admin_not_banned`).

**Инвентарь** игрока виден в его карточке: последние 500 предметов (новые сверху), `count` и `value` (суммарная цена) — по всему инвентарю.

### Резервные копии базы (только главный администратор)

| Метод | Путь | Тело | Ответ |
|---|---|---|---|
| GET 👑 | `/api/admin/backup` | — | `{ tables: [{ name, rows }], databaseBytes, migrations, maxUploadMb }` |
| GET 👑 | `/api/admin/backup/download` | — | файл `scrumdrop-backup-ГГГГ-ММ-ДД-ЧЧММ.gz` |
| POST 👑 | `/api/admin/backup/restore?confirm=restore` | файл копии (gzip или текст), `Content-Type: application/octet-stream` | `{ restored: true, createdAt, tables }` |

👑 — только главный администратор, остальным `403 main_admin_only`. В админ-панели это раздел «Резервные копии» (`#admin/backup`), другим администраторам он не виден.

Копию делает сам сервер, без `pg_dump` (`src/application/admin/backup.ts`): все таблицы схемы `public` в порядке внешних ключей, по строке JSON на запись (`row_to_json` → `jsonb_populate_recordset`, поэтому типы сохраняются точно), в одной транзакции `REPEATABLE READ` — копия согласована, даже если на сайте в это время играют. Таблица `sessions` не выгружается, `schema_migrations` — только списком в заголовке.

Восстановление идёт одной транзакцией: проверка файла и версии схемы → очистка всех таблиц → загрузка строк → сверка числа строк с заголовком → сдвиг счётчиков id. Любая ошибка — откат, данные остаются прежними (`400 backup_invalid`: не тот файл, файл оборван или повреждён; `409 backup_version_mismatch`: копия с другим набором миграций — восстанавливайте на той же версии сайта). После успешного восстановления все входы закрыты, кэш каталога сброшен; перезапуск не нужен. Размер загружаемого файла — до `BACKUP_MAX_MB` (по умолчанию 200 МБ).

Перенос на другой сервер: скачать копию → развернуть ту же версию проекта на новом сервере → войти главным администратором (секреты `ADMIN_USERNAME`…) → «Восстановить из копии». После восстановления главным будет тот, кто был главным в копии.

### Служебное

`GET /api/health` → `{ "status": "ok" }`, если сервер видит базу.

## Безопасность

- Пароли — bcrypt; сессионный токен хранится в БД только как SHA-256.
- Cookie `HttpOnly`, `SameSite=Lax`, `Secure` при `NODE_ENV=production`.
- POST/PATCH с чужого `Origin` отклоняются (`403`), на вход и регистрацию стоит ограничение частоты. Счётчики хранятся в Redis, поэтому лимит общий для всех инстансов сервера; без Redis работает локальный fallback.
- Случайный предмет выбирает сервер (`crypto.randomInt`), клиент на результат не влияет. Колоду покера тасует сервер тем же генератором, а колода и карты ботов в ответы не попадают.
- Заголовки CSP, `X-Frame-Options`, `nosniff`.
- Админ-панель: роль проверяется сервером на каждый запрос, каждое изменение баланса и роли пишется в `admin_actions` с автором и причиной. Баланс администраторов из панели не меняется, свою роль администратор изменить не может.
