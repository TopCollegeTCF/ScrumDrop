BEGIN;

CREATE TABLE rocket_rounds (
    id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    launch_at        TIMESTAMPTZ NOT NULL,
    crash_at         TIMESTAMPTZ NOT NULL CHECK (crash_at >= launch_at),
    crash_multiplier INTEGER NOT NULL CHECK (crash_multiplier >= 100),
    closed_at        TIMESTAMPTZ
);

CREATE UNIQUE INDEX rocket_rounds_one_open ON rocket_rounds ((true)) WHERE closed_at IS NULL;

ALTER TABLE bets ADD COLUMN rocket_round_id BIGINT REFERENCES rocket_rounds (id);
CREATE UNIQUE INDEX bets_rocket_player_once ON bets (rocket_round_id, user_id) WHERE rocket_round_id IS NOT NULL;

-- Возвращаем монеты по незавершённым персональным полётам при переходе в общий зал.
WITH cancelled AS (
    UPDATE bets b SET status = 'void', payout = amount, settled_at = clock_timestamp()
      FROM games g WHERE g.id = b.game_id AND g.code = 'rocket' AND b.status = 'pending'
    RETURNING b.id, b.user_id, b.amount
), totals AS (
    SELECT user_id, sum(amount)::bigint AS amount FROM cancelled GROUP BY user_id
), updated AS (
    UPDATE users u SET balance = balance + t.amount FROM totals t WHERE u.id = t.user_id
    RETURNING u.id, u.balance, t.amount
)
INSERT INTO transactions (user_id, bet_id, type, amount, balance_after)
SELECT c.user_id, c.id, 'refund', c.amount,
       u.balance - u.amount + sum(c.amount) OVER (PARTITION BY c.user_id ORDER BY c.id)
  FROM cancelled c JOIN updated u ON u.id = c.user_id;

COMMIT;
