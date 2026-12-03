-- ScrumDrop · 016: бан игроков
--
-- Администратор может заблокировать обычного игрока навсегда или на срок и снять блокировку.
-- Заблокированный игрок не может войти, а его открытые сессии закрываются сразу.
--
--   users.banned_at     — когда выдан бан (NULL — бана нет);
--   users.banned_until  — до какого момента (NULL — навсегда); после этого момента бан не действует;
--   users.ban_reason    — причина (необязательна).
--
-- Каждый бан и разбан пишется в admin_actions ('ban' / 'unban', details = {"until": …}).
-- Файл можно выполнить повторно.

BEGIN;

ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_at    TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_until TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ban_reason   TEXT;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_ban_consistent;
ALTER TABLE users
    ADD CONSTRAINT users_ban_consistent
        CHECK (banned_at IS NOT NULL OR (banned_until IS NULL AND ban_reason IS NULL));

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_ban_until_after_start;
ALTER TABLE users
    ADD CONSTRAINT users_ban_until_after_start CHECK (banned_until IS NULL OR banned_until > banned_at);

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_ban_reason_valid;
ALTER TABLE users
    ADD CONSTRAINT users_ban_reason_valid
        CHECK (ban_reason IS NULL OR (char_length(ban_reason) BETWEEN 1 AND 200 AND ban_reason = btrim(ban_reason)));

-- Главного администратора заблокировать нельзя даже прямым запросом.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_main_admin_not_banned;
ALTER TABLE users
    ADD CONSTRAINT users_main_admin_not_banned CHECK (NOT (is_main_admin AND banned_at IS NOT NULL));

CREATE INDEX IF NOT EXISTS users_banned_idx ON users (banned_at DESC) WHERE banned_at IS NOT NULL;

COMMENT ON COLUMN users.banned_at IS 'Когда выдан бан; NULL — бана нет';
COMMENT ON COLUMN users.banned_until IS 'Бан действует до этого момента; NULL — навсегда';
COMMENT ON COLUMN users.ban_reason IS 'Причина бана (необязательна)';

-- Журнал администраторов: новые действия «бан» и «разбан».
ALTER TABLE admin_actions DROP CONSTRAINT IF EXISTS admin_actions_action_valid;
ALTER TABLE admin_actions
    ADD CONSTRAINT admin_actions_action_valid CHECK (action IN ('balance_adjust', 'role_change', 'ban', 'unban'));

ALTER TABLE admin_actions DROP CONSTRAINT IF EXISTS admin_actions_ban_has_no_money;
ALTER TABLE admin_actions
    ADD CONSTRAINT admin_actions_ban_has_no_money
        CHECK (action NOT IN ('ban', 'unban') OR (transaction_id IS NULL AND amount IS NULL));

COMMIT;
