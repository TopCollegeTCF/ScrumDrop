BEGIN;

ALTER TABLE transactions DROP CONSTRAINT IF EXISTS transactions_type_valid;
ALTER TABLE transactions ADD CONSTRAINT transactions_type_valid CHECK (
    type IN ('bet', 'win', 'bonus', 'signup_bonus', 'admin_adjust', 'refund', 'case_open',
             'top_up', 'skin_buy', 'skin_sell', 'skin_upgrade')
);

ALTER TABLE transactions DROP CONSTRAINT IF EXISTS transactions_upgrade_stake_negative;
ALTER TABLE transactions ADD CONSTRAINT transactions_upgrade_stake_negative
    CHECK (type <> 'skin_upgrade' OR amount < 0);

COMMIT;
