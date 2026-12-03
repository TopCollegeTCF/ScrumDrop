# База данных ScrumDrop

PostgreSQL-схема ScrumDrop: пользователи и сессии, кейсы и предметы, открытия, инвентарь, журнал баланса и бонусы, покерные столы и раздачи. Покер пишет ставки в общие `games` и `bets`; остальные игры из `games` пока ждут своей очереди.

## Быстрый старт

Проще всего — запустить сервер ([server/README.md](../server/README.md)): при старте он сам применяет все миграции и `db/seed.sql`, а применённые файлы записывает в `schema_migrations`. Отдельно это делает `npm run db:migrate` в папке `server`. Без Docker базу поднимает `npm run db:local`.

### Docker

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d postgres redis
```

Поднимает PostgreSQL 16 на `localhost:5432` (и Redis на `6379`) для сервера, запущенного на компьютере (`npm run dev`). Таблицы и справочники создаёт сервер при старте: все `db/migrations/*.sql` по порядку и `db/seed.sql` (семь игр, десять кейсов, одиннадцать предметов). Отдельно это делает `npm run db:migrate` в папке `server`.

Строка подключения:

```text
postgresql://scrumdrop:scrumdrop@localhost:5432/scrumdrop
```

Просто `docker compose up -d --build` запускает весь сайт в Docker — сервер, базу и Redis; так проект работает и на хостинге. Там база наружу не открыта, сервер обращается к ней по имени сервиса `postgres`.

Остановить:

```bash
docker compose down
```

Удалить данные и создать всё заново:

```bash
docker compose down -v
```

`down -v` удаляет том `scrumdrop_pgdata` с данными; при следующем запуске сервер создаст таблицы заново.

### Без Docker

```bash
createdb -U postgres scrumdrop
psql -U postgres -d scrumdrop -f db/migrations/001_init.sql
psql -U postgres -d scrumdrop -f db/migrations/002_cases_auth.sql
psql -U postgres -d scrumdrop -f db/migrations/003_poker.sql
psql -U postgres -d scrumdrop -f db/seed.sql
```

Если база уже создана и нужно начать с нуля:

```bash
dropdb -U postgres scrumdrop
createdb -U postgres scrumdrop
psql -U postgres -d scrumdrop -f db/migrations/001_init.sql
psql -U postgres -d scrumdrop -f db/migrations/002_cases_auth.sql
psql -U postgres -d scrumdrop -f db/migrations/003_poker.sql
psql -U postgres -d scrumdrop -f db/seed.sql
```

`002_cases_auth.sql` и `003_poker.sql` идемпотентны: их можно выполнить повторно без ошибок.

## Схема

```mermaid
erDiagram
    users ||--o{ bets : "делает"
    games ||--o{ bets : "в игре"
    users ||--o{ transactions : "журнал"
    bets ||--o{ transactions : "списание и выигрыш"
    users ||--o{ bonuses : "получает"

    users {
        bigint id PK
        text username UK
        text email UK
        text password_hash
        bigint balance
        text role
        timestamptz created_at
        timestamptz last_login_at
    }

    games {
        bigint id PK
        text code UK
        text name
        bigint min_bet
        bigint max_bet
        boolean is_active
        timestamptz created_at
    }

    bets {
        bigint id PK
        bigint user_id FK
        bigint game_id FK
        uuid request_id
        bigint amount
        bigint payout
        jsonb bet_data
        jsonb result_data
        text status
        timestamptz created_at
        timestamptz settled_at
    }

    transactions {
        bigint id PK
        bigint user_id FK
        bigint bet_id FK
        text type
        bigint amount
        bigint balance_after
        timestamptz created_at
    }

    bonuses {
        bigint id PK
        bigint user_id FK
        text bonus_type
        bigint amount
        timestamptz claimed_at
    }
```

### Кейсы, сессии и инвентарь (002)

```mermaid
erDiagram
    users ||--o{ sessions : "входы"
    cases ||--o{ case_items : "состав"
    items ||--o{ case_items : "входит в"
    users ||--o{ case_openings : "открывает"
    case_items ||--o{ case_openings : "выпало"
    case_openings ||--|| inventory_items : "награда"
    case_openings ||--|| transactions : "case_open"

    sessions {
        bigint id PK
        bigint user_id FK
        text token_hash UK
        timestamptz expires_at
    }

    cases {
        bigint id PK
        text code UK
        text name
        bigint price
        text image
        int sort_order
        boolean is_active
    }

    items {
        bigint id PK
        text code UK
        text name
        text rarity
    }

    case_items {
        bigint case_id PK
        bigint item_id PK
        int weight
    }

    case_openings {
        bigint id PK
        bigint user_id FK
        bigint case_id FK
        bigint item_id FK
        uuid request_id
        bigint price
        timestamptz opened_at
    }

    inventory_items {
        bigint id PK
        bigint user_id FK
        bigint item_id FK
        bigint opening_id FK
        smallint upgrade_level
        timestamptz acquired_at
    }
```

### Покер (003)

```mermaid
erDiagram
    users ||--o{ poker_sessions : "садится за стол"
    bets ||--|| poker_sessions : "бай-ин"
    poker_sessions ||--o{ poker_hands : "раздачи"

    poker_sessions {
        bigint id PK
        bigint user_id FK
        bigint bet_id FK
        text status
        jsonb state
        timestamptz created_at
        timestamptz closed_at
    }

    poker_hands {
        bigint id PK
        bigint session_id FK
        bigint user_id FK
        int hand_no
        jsonb hole_cards
        jsonb board
        bigint pot
        bigint invested
        bigint won
        jsonb result_data
    }
```

## Таблицы

### `users`

Игроки и администраторы.

| Поле | Смысл |
|---|---|
| `username` | Уникальный логин, регистр не важен |
| `email` | Уникальная почта, регистр не важен |
| `password_hash` | Только bcrypt/argon2-хеш, не пароль |
| `balance` | Баланс в фишках, не может быть отрицательным |
| `role` | `user` или `admin` |
| `last_login_at` | Время последнего входа |

Уникальность логина и почты сделана через индексы по `lower(...)`, поэтому `Demo` и `demo` — один пользователь. При входе ищите так:

```sql
SELECT * FROM users WHERE lower(username) = lower($1);
```

### `games`

Справочник игр. `code` — машинный код (`slots`, `roulette`, `blackjack`, `dice`, `poker`, `rocket`, `minedrop`), `name` — подпись для интерфейса. `is_active = FALSE` означает, что игра выключена админом.

### `bets`

Одна запись — одна ставка (раунд).

| Поле | Смысл |
|---|---|
| `request_id` | Необязательный ключ идемпотентности от клиента |
| `amount` | Сколько поставили |
| `payout` | Сколько вернули: выигрыш или возврат ставки; `0` при проигрыше |
| `bet_data` | JSONB: на что ставили, например `{"selection": "red"}` |
| `result_data` | JSONB: что выпало, например `{"number": 17}` |
| `status` | `pending`, `won`, `lost` или `void` |
| `settled_at` | Когда ставка рассчитана |

`pending` нужен для игр вроде «Ракеты»: ставка уже списана, но раунд ещё идёт. У `pending` `payout = 0` и `settled_at` пустой; у `won`/`lost`/`void` время расчёта заполнено. Для мгновенных игр ставку можно сразу записывать как `won`/`lost`.

`request_id` — необязательный UUID, который клиент присылает вместе с запросом на ставку. Если запрос повторится (двойной клик, retry), уникальный индекс `(user_id, request_id)` не даст создать вторую ставку.

### `transactions`

Журнал всех изменений баланса. Это источник истины для денег.

| Поле | Смысл |
|---|---|
| `type` | `bet`, `win`, `bonus`, `signup_bonus`, `admin_adjust`, `refund`, `case_open`, `top_up` |
| `opening_id` | Открытие кейса для `case_open` (миграция 002) |
| `request_id` | Ключ идемпотентности для `top_up`: уникален в паре с `user_id` (миграция 002) |
| `amount` | Со знаком: `-` списание, `+` начисление |
| `balance_after` | Баланс сразу после операции |
| `bet_id` | Ссылка на ставку; пустая у бонусов и ручных корректировок |

`refund` добавлен для отмены раунда: например, сервер упал во время «Ракеты», ставку нужно вернуть. В исходном списке из issue его не было, но без него `void`-ставку нечем закрыть.

### `bonuses`

Выданные бонусы. `bonus_type` — `signup_bonus`, `bonus` или `promo`. Стартовый бонус можно получить только один раз: это защищает частичный уникальный индекс. Каждое начисление должно также попадать в `transactions` с типом `bonus` или `signup_bonus`.

### Поля `users` из миграции 002

| Поле | Смысл |
|---|---|
| `display_name` | Имя игрока в интерфейсе, 1–24 символа; `NULL` — показывать `username` |
| `avatar` | Код кейса, картинка которого служит аватаркой (по умолчанию `prism`) |
| `reaction_best_ms` | Рекорд мини-игры «Тест реакции» |

### `sessions`

Входы в аккаунт. Cookie хранит случайный токен, в таблице лежит только его SHA-256 (`token_hash`), поэтому утечка базы не даёт войти чужими сессиями. Просроченные сессии (`expires_at`) не принимаются и удаляются при следующем входе игрока. При удалении пользователя его сессии удаляются каскадом.

### `cases`, `items`, `case_items`

Каталог. `cases.price` — цена открытия, `cases.image` — адрес картинки на сайте (`cases/N.jpg`; файлы лежат в `frontend/assets/cases`, сервер отдаёт их по старому адресу `/cases/*`), `sort_order` — порядок в каталоге, `is_active = FALSE` скрывает кейс. `items.rarity` — `common`, `rare`, `epic` или `legendary`. Шанс предмета в кейсе равен `weight / сумма weight` этого кейса: в стартовых данных обычный предмет — 75, Кристалл — 25.

### `case_openings`

Одна строка — одно открытие. `price` — сколько списали на момент открытия. Составной внешний ключ `(case_id, item_id) → case_items` гарантирует, что награда принадлежит открытому кейсу. Уникальная пара `(user_id, request_id)` защищает от двойного открытия при повторе запроса.

### `inventory_items`

Коллекция игрока: один экземпляр на открытие (`opening_id` уникален). `upgrade_level` повышает Апгрейдер; сервер ограничивает его значением `+1`.

### Открытие кейса

Сервер выполняет всё в одной транзакции:

```sql
BEGIN;

-- 1. Открытие. При повторе того же request_id вставка ничего не делает,
--    и сервер возвращает ранее сохранённый результат.
INSERT INTO case_openings (user_id, case_id, item_id, request_id, price)
VALUES (1, 1, 11, '3f0c8f0e-7a6b-4c2d-9e1f-1234567890ab', 30)
ON CONFLICT (user_id, request_id) DO NOTHING
RETURNING id; -- например, 7

-- 2. Условное списание вместе с журналом. 0 строк — «Недостаточно монет», ROLLBACK.
WITH updated AS (
    UPDATE users SET balance = balance - 30
     WHERE id = 1 AND balance >= 30
    RETURNING balance
)
INSERT INTO transactions (user_id, opening_id, type, amount, balance_after)
SELECT 1, 7, 'case_open', -30, balance FROM updated;

-- 3. Предмет в коллекцию.
INSERT INTO inventory_items (user_id, item_id, opening_id) VALUES (1, 11, 7);

COMMIT;
```

### `poker_sessions`, `poker_hands`

Покер — техасский холдем против ботов — играется «столом». Одна посадка = одна строка `poker_sessions` и одна ставка в `bets` (игра `poker`). Пока игрок сидит, фишки лежат на столе в `poker_sessions.state`: там весь стол целиком — колода, карты, стеки ботов. Колоду и чужие карты видит только сервер. Одна фишка = одна монета.

| Событие | `bets` | `transactions` |
|---|---|---|
| Сел за стол с бай-ином 100 | новая строка: `amount = 100`, `status = 'pending'`, `request_id` от клиента | `bet`, `−100` |
| Играет раздачи | — | — |
| Встал с 134 фишками | `payout = 134`, `status = 'won'`, итог в `result_data` | `win`, `+134` |
| Проиграл все фишки | `payout = 0`, `status = 'lost'`, сессия закрывается сама | — |

`won` значит «со стола вернулись фишки», даже если их меньше бай-ина; прибыль — `result_data.profit`. Уникальный индекс `poker_sessions_one_active` разрешает игроку только один открытый стол, `request_id` в `bets` защищает от двойного бай-ина при повторе запроса.

Каждая сыгранная раздача пишется в `poker_hands`: карты игрока, борд, весь банк, сколько игрок поставил (`invested`) и забрал (`won`), итог в `result_data`. Бай-ин ограничен `games.min_bet`…`max_bet` строки `poker` (40…400), блайнды 1/2 заданы в `server/src/domain/poker/solo-session.ts`. Если выключить игру (`games.is_active = FALSE`), сесть и начать новую раздачу нельзя, а встать из-за стола — можно.

### Покерные комнаты (006)

Общий стол для нескольких живых игроков и ботов хранится целиком в `poker_rooms.state`: места, боты, колода, кто ходит и до какого момента. `version` растёт с каждым изменением стола — клиенты спрашивают «что нового после версии N». `next_tick_at` — когда серверу самому продвинуть игру (ход бота, конец времени на ход, новая раздача); по нему работают серверные часы.

Посадка за общий стол — это строка `poker_sessions` с `room_id`: уникальный индекс `poker_sessions_one_active` не даёт сидеть за двумя столами сразу, а раздачи пишутся в `poker_hands`, как у стола с ботами (в `result_data.roomId` — номер комнаты).

| Событие | `bets` | `transactions` |
|---|---|---|
| Сел в комнату с бай-ином 100 | новая строка: `amount = 100`, `status = 'pending'`, `bet_data.kind = 'poker_room'` | `bet`, `−100` |
| Играет раздачи | — | — |
| Встал с 134 фишками | `payout = 134`, `status = 'won'`, `result_data.reason = 'leave'` | `win`, `+134` |
| Проиграл все фишки | `payout = 0`, `status = 'lost'`, `result_data.reason = 'bust'` | — |

Ушедший посреди раздачи сбрасывает карты сразу, а расчёт (`win`) записывается, когда раздача закончится. Комната закрывается (`status = 'closed'`), когда за столом не осталось живых игроков.

## Правила

- `payout` — валовая сумма возврата. Если поставили 100 и выиграли 250, то `payout = 250`, а чистый выигрыш — `150`. В журнале будет `-100` (`bet`) и `+250` (`win`).
- `users.balance` — быстрый кэш для интерфейса. Источник истины — сумма `transactions.amount`.
- Все изменения баланса делаются в одной транзакции БД вместе с записью в `transactions`.
- Баланс нельзя уводить в минус: это проверяет `CHECK (balance >= 0)` и условие `balance >= amount` при списании.
- Журнал append-only: транзакции не редактируются и не удаляются. Для отмены ставки используйте `status = 'void'` и `refund`.

Проверка, что баланс сходится с журналом:

```sql
SELECT u.id, u.username, u.balance, COALESCE(SUM(t.amount), 0) AS ledger_balance
FROM users u
LEFT JOIN transactions t ON t.user_id = u.id
GROUP BY u.id, u.username, u.balance
HAVING u.balance <> COALESCE(SUM(t.amount), 0);
```

Если запрос что-то вернул — баланс и журнал разошлись.

## Как менять баланс

### Списание ставки

```sql
BEGIN;

-- 1. Создаём ставку. request_id клиент генерирует один раз на попытку.
INSERT INTO bets (user_id, game_id, request_id, amount, bet_data)
VALUES (1, 1, '3f0c8f0e-7a6b-4c2d-9e1f-1234567890ab', 100, '{"selection": "red"}')
RETURNING id; -- например, 42

-- 2. Списываем ставку и пишем журнал одной операцией.
WITH updated AS (
    UPDATE users
       SET balance = balance - 100
     WHERE id = 1
       AND balance >= 100
    RETURNING balance
)
INSERT INTO transactions (user_id, bet_id, type, amount, balance_after)
SELECT 1, 42, 'bet', -100, balance
FROM updated;

COMMIT;
```

`UPDATE ... WHERE balance >= 100` блокирует строку пользователя и не даёт уйти в минус даже при двух одновременных запросах. Если `INSERT` вставил 0 строк, денег не хватило — транзакцию нужно откатить.

### Начисление выигрыша

```sql
BEGIN;

UPDATE bets
   SET status = 'won',
       payout = 250,
       result_data = '{"symbols": ["cherry", "cherry", "cherry"]}',
       settled_at = now()
 WHERE id = 42
   AND status = 'pending';

WITH updated AS (
    UPDATE users
       SET balance = balance + 250
     WHERE id = 1
    RETURNING balance
)
INSERT INTO transactions (user_id, bet_id, type, amount, balance_after)
SELECT 1, 42, 'win', 250, balance
FROM updated;

COMMIT;
```

`UPDATE ... WHERE id = 42 AND status = 'pending'` должен обновить ровно одну строку. Если обновилось 0 строк, ставка уже рассчитана — начислять выигрыш нельзя. Уникальный индекс `transactions_one_win_per_bet` дополнительно не даст записать второй `win` по той же ставке.

### Стартовый бонус

Создайте пользователя с `balance = 0`, затем начислите бонус через `transactions`:

```sql
BEGIN;

INSERT INTO users (username, email, password_hash)
VALUES ('demo', 'demo@example.com', '<bcrypt-hash>')
RETURNING id; -- например, 1

WITH updated AS (
    UPDATE users SET balance = balance + 100 WHERE id = 1 RETURNING balance
)
INSERT INTO transactions (user_id, type, amount, balance_after)
SELECT 1, 'signup_bonus', 100, balance FROM updated;

COMMIT;
```

Так журнал сразу сходится с балансом. Не задавайте стартовый баланс напрямую в `INSERT INTO users`, иначе `balance_after` и сумма журнала разойдутся. Для стартового бонуса также добавьте строку в `bonuses` с `bonus_type = 'signup_bonus'`.

### Админ (005)

Администратор — обычная строка `users` с `role = 'admin'`. Создавать и назначать администраторов удобнее командой сервера — она пишет действие в журнал:

```powershell
cd server
npm run admin -- create <логин> <почта>   # новый аккаунт администратора
npm run admin -- promote <логин или почта> # выдать права существующему игроку
npm run admin -- demote <логин или почта>  # снять права
npm run admin -- list
```

Ручное изменение баланса из админ-панели — это транзакция типа `admin_adjust` плюс строка в `admin_actions` с автором и причиной:

```sql
BEGIN;

SELECT role, balance FROM users WHERE id = 7 FOR UPDATE; -- только role = 'user'

WITH updated AS (
    UPDATE users SET balance = balance + 500 WHERE id = 7 RETURNING balance
)
INSERT INTO transactions (user_id, type, amount, balance_after, request_id)
SELECT 7, 'admin_adjust', 500, balance, '<uuid>' FROM updated
RETURNING id; -- например, 120

INSERT INTO admin_actions (admin_id, target_user_id, action, amount, transaction_id, reason, details)
VALUES (1, 7, 'balance_adjust', 500, 120, 'Компенсация за сбой', '{"balanceBefore": 400, "balanceAfter": 900}');

COMMIT;
```

Списание — та же операция с отрицательной суммой; приложение проверяет, что баланс не уйдёт в минус. Баланс самих администраторов из панели не меняется.

### `admin_actions`

Журнал действий администраторов: `balance_adjust` (сумма, ссылка на транзакцию, обязательная причина) и `role_change` (`details = {"from", "to"}`). `admin_id = NULL` — действие выполнено консольной командой `npm run admin`. Строки только добавляются.

## Ограничения и индексы

Что уже защищено на уровне БД:

- уникальные `username` и `email` без учёта регистра;
- один `signup_bonus` на пользователя;
- `balance >= 0`, `amount > 0`, `payout >= 0`;
- `min_bet <= max_bet`, `min_bet > 0`;
- допустимые `role`, `status`, `type`;
- `bet_data` и `result_data` — именно JSON-объекты, не массивы и не строки;
- у `bet`-транзакции сумма отрицательная, у `win`/`refund` — положительная;
- транзакция и её ставка принадлежат одному пользователю (составной FK);
- одна `bet`-, одна `win`- и одна `refund`-транзакция на ставку;
- уникальная пара `(user_id, request_id)`, если `request_id` передан;
- быстрые выборки истории по пользователю и игре, отдельный индекс для `pending`-ставок.

Проверки, которые остаются на стороне приложения:

- `games.is_active` перед созданием ставки;
- `amount` в пределах `min_bet`/`max_bet`;
- сгенерировать `request_id` на клиенте и переиспользовать его при повторе запроса;
- что `bets.amount` совпадает с `-transactions.amount` для типа `bet`;
- что `payout` совпадает с суммой `win`/`refund`-транзакций;
- что `bonuses.amount` совпадает с суммой соответствующей `bonus`/`signup_bonus`-транзакции;
- правила игр и ГСЧ.

## Что не входит

- Аутентификация — на стороне приложения; в БД хранятся только хеши паролей и хеши сессионных токенов.
- ГСЧ и игровая логика — на стороне приложения.
- Реальные деньги, депозиты и выводы — фишки виртуальные.
- Сложные ставки (split/double-down в блэкджеке) — текущая модель `bets` = одна ставка на раунд. Покер обходит это так: ставка — вся посадка за стол, а торговля внутри раздач хранится в `poker_sessions.state`.
- Миграционный инструмент (Flyway, Liquibase, Prisma) — пока один SQL-файл. Когда схема начнёт меняться, файлы миграций нужно добавлять с новыми номерами.
