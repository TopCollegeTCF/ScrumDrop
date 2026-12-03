INSERT INTO games (code, name, min_bet, max_bet, is_active) VALUES
    ('flight',    'Самолёт «Вираж»',        300, 300, TRUE)
ON CONFLICT (code) DO NOTHING;
