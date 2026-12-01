-- ScrumDrop · 006: покерные комнаты — общие столы для нескольких игроков и ботов
--
-- Комната хранит стол целиком в poker_rooms.state (места, боты, колода, таймеры) —
-- как poker_sessions.state у стола с ботами. Деньги идут тем же путём:
--   сел в комнату   → bets (amount = бай-ин, status = 'pending') + transactions('bet', −бай-ин)
--                     + poker_sessions (room_id = комната) — одна активная посадка на игрока
--   играет          → фишки на столе, в poker_rooms.state; раздачи пишутся в poker_hands
--   встал           → bets.payout = фишки, status = 'won' + transactions('win', +фишки)
--   проиграл всё    → bets.payout = 0, status = 'lost'
--
-- Файл можно выполнить повторно: всё создаётся с IF NOT EXISTS.

BEGIN;

CREATE TABLE IF NOT EXISTS poker_rooms (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name         TEXT        NOT NULL,
    -- Владелец добавляет места и ботов; уходит — права переходят следующему игроку.
    owner_id     BIGINT      REFERENCES users (id) ON DELETE RESTRICT,
    created_by   BIGINT      NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    status       TEXT        NOT NULL DEFAULT 'open',
    state        JSONB       NOT NULL DEFAULT '{}'::jsonb,
    -- Растёт при каждом изменении стола: клиент спрашивает «что нового после версии N».
    version      BIGINT      NOT NULL DEFAULT 0,
    -- Когда серверу самому продвинуть игру: ход бота, конец времени на ход, новая раздача.
    next_tick_at TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at    TIMESTAMPTZ,

    CONSTRAINT poker_rooms_name_valid CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
    CONSTRAINT poker_rooms_status_valid CHECK (status IN ('open', 'closed')),
    CONSTRAINT poker_rooms_state_is_object CHECK (jsonb_typeof(state) = 'object'),
    CONSTRAINT poker_rooms_closed_has_time CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
    CONSTRAINT poker_rooms_version_non_negative CHECK (version >= 0)
);

CREATE INDEX IF NOT EXISTS poker_rooms_open_idx ON poker_rooms (created_at DESC) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS poker_rooms_tick_idx ON poker_rooms (next_tick_at)
    WHERE status = 'open' AND next_tick_at IS NOT NULL;

COMMENT ON TABLE poker_rooms IS 'Общие покерные столы; state — стол целиком, только для сервера';
COMMENT ON COLUMN poker_rooms.version IS 'Номер изменения стола; клиент опрашивает GET /api/poker/rooms/:id?since=version';
COMMENT ON COLUMN poker_rooms.next_tick_at IS 'Когда серверные часы продвинут игру сами';

-- Посадка за общий стол — тоже poker_sessions: уникальный индекс poker_sessions_one_active
-- не даёт сидеть сразу за двумя столами, а история раздач (poker_hands) работает как раньше.
ALTER TABLE poker_sessions ADD COLUMN IF NOT EXISTS room_id BIGINT REFERENCES poker_rooms (id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS poker_sessions_room_idx ON poker_sessions (room_id) WHERE room_id IS NOT NULL;

COMMENT ON COLUMN poker_sessions.room_id IS 'Комната для посадки за общий стол; NULL — стол против ботов';

COMMIT;
