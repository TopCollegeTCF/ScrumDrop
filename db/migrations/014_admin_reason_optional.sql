-- ScrumDrop · 014: причина изменения баланса администратором необязательна
--
-- Раньше admin_actions('balance_adjust') требовал непустую причину. Теперь администратор может
-- оставить её пустой — в журнал пишется NULL. Сумма и запись в transactions по-прежнему обязательны.
-- Файл можно выполнить повторно.

BEGIN;

ALTER TABLE admin_actions DROP CONSTRAINT IF EXISTS admin_actions_balance_complete;
ALTER TABLE admin_actions
    ADD CONSTRAINT admin_actions_balance_complete
        CHECK (action <> 'balance_adjust'
               OR (transaction_id IS NOT NULL AND amount IS NOT NULL AND amount <> 0));

COMMENT ON COLUMN admin_actions.reason IS 'Причина действия администратора; NULL — не указана';

COMMIT;
