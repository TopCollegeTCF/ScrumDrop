BEGIN;

UPDATE games SET max_bet = 1000000 WHERE code = 'slots';

COMMIT;
