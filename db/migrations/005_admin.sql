-- ScrumDrop · 005: администраторы
--
-- Роль администратора уже есть в users.role ('user' | 'admin'), а тип операции
-- admin_adjust — в transactions.type (001_init.sql). Здесь добавляется журнал
-- действий администраторов и индексы для лент админ-панели.
--
--   изменил баланс  → transactions('admin_adjust', ±сумма) + admin_actions('balance_adjust')
--   изменил роль    → admin_actions('role_change', details = {"from": ..., "to": ...})
--
-- Создать первого администратора: cd server && npm run admin -- create <логин> <почта>
-- Файл можно выполнить повторно: всё создаётся с IF NOT EXISTS.

BEGIN;

-- ---------------------------------------------------------------------------
-- admin_actions: кто из администраторов, что и кому сделал
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin_actions (
    id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- NULL — действие выполнено из консоли (npm run admin), а не из админ-панели.
    admin_id       BIGINT      REFERENCES users (id) ON DELETE RESTRICT,
    target_user_id BIGINT      NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    action         TEXT        NOT NULL,
    amount         BIGINT,
    transaction_id BIGINT      REFERENCES transactions (id) ON DELETE RESTRICT,
    reason         TEXT,
    details        JSONB       NOT NULL DEFAULT '{}'::jsonb,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT admin_actions_transaction_unique UNIQUE (transaction_id),
    CONSTRAINT admin_actions_action_valid CHECK (action IN ('balance_adjust', 'role_change')),
    CONSTRAINT admin_actions_reason_valid
        CHECK (reason IS NULL OR (char_length(reason) BETWEEN 1 AND 200 AND reason = btrim(reason))),
    CONSTRAINT admin_actions_details_is_object CHECK (jsonb_typeof(details) = 'object'),
    -- Изменение баланса всегда с суммой, причиной и записью в журнале операций.
    CONSTRAINT admin_actions_balance_complete
        CHECK (action <> 'balance_adjust'
               OR (transaction_id IS NOT NULL AND amount IS NOT NULL AND amount <> 0 AND reason IS NOT NULL)),
    CONSTRAINT admin_actions_role_has_no_money
        CHECK (action <> 'role_change' OR (transaction_id IS NULL AND amount IS NULL))
);

CREATE INDEX IF NOT EXISTS admin_actions_created_idx ON admin_actions (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS admin_actions_target_idx ON admin_actions (target_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS admin_actions_admin_idx ON admin_actions (admin_id, created_at DESC);

COMMENT ON TABLE admin_actions IS 'Журнал действий администраторов: изменения баланса и ролей';
COMMENT ON COLUMN admin_actions.admin_id IS 'Кто выполнил действие; NULL — консольная команда npm run admin';
COMMENT ON COLUMN admin_actions.amount IS 'Для balance_adjust — сумма со знаком, как в transactions.amount';
COMMENT ON COLUMN admin_actions.details IS 'balance_adjust: {"balanceBefore", "balanceAfter"}; role_change: {"from", "to"}';

-- ---------------------------------------------------------------------------
-- Индексы для общих лент админ-панели (все игроки сразу)
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS transactions_created_idx ON transactions (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS transactions_type_created_idx ON transactions (type, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS bets_created_idx ON bets (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS users_created_idx ON users (created_at DESC, id DESC);

COMMIT;
