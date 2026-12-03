BEGIN;

ALTER TABLE items ADD COLUMN IF NOT EXISTS skin_number SMALLINT UNIQUE;
ALTER TABLE items ADD COLUMN IF NOT EXISTS model TEXT;
ALTER TABLE items DROP CONSTRAINT IF EXISTS items_rarity_valid;
ALTER TABLE items ADD CONSTRAINT items_rarity_valid CHECK (
    rarity IN ('common', 'rare', 'epic', 'legendary',
               'consumer', 'industrial', 'military', 'restricted', 'classified', 'covert', 'extraordinary')
);

CREATE TABLE IF NOT EXISTS skin_variants (
    code TEXT PRIMARY KEY,
    item_id BIGINT NOT NULL REFERENCES items (id),
    wear TEXT NOT NULL CHECK (wear IN ('BS', 'WW', 'FT', 'MW', 'FN')),
    startrack BOOLEAN NOT NULL,
    price BIGINT NOT NULL UNIQUE CHECK (price BETWEEN 5 AND 1500000),
    UNIQUE (item_id, wear, startrack),
    UNIQUE (item_id, code)
);

ALTER TABLE case_openings ADD COLUMN IF NOT EXISTS skin_variant_code TEXT;
ALTER TABLE case_openings ADD COLUMN IF NOT EXISTS batch_id UUID;
ALTER TABLE case_openings ADD COLUMN IF NOT EXISTS batch_position SMALLINT;
ALTER TABLE case_openings DROP CONSTRAINT IF EXISTS case_openings_skin_fk;
ALTER TABLE case_openings ADD CONSTRAINT case_openings_skin_fk
    FOREIGN KEY (item_id, skin_variant_code) REFERENCES skin_variants (item_id, code);
CREATE UNIQUE INDEX IF NOT EXISTS case_openings_batch_position_idx
    ON case_openings (user_id, batch_id, batch_position) WHERE batch_id IS NOT NULL;

ALTER TABLE inventory_items ALTER COLUMN opening_id DROP NOT NULL;
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS skin_variant_code TEXT;
ALTER TABLE inventory_items DROP CONSTRAINT IF EXISTS inventory_items_skin_fk;
ALTER TABLE inventory_items ADD CONSTRAINT inventory_items_skin_fk
    FOREIGN KEY (item_id, skin_variant_code) REFERENCES skin_variants (item_id, code);

ALTER TABLE transactions DROP CONSTRAINT IF EXISTS transactions_type_valid;
ALTER TABLE transactions ADD CONSTRAINT transactions_type_valid CHECK (
    type IN ('bet', 'win', 'bonus', 'signup_bonus', 'admin_adjust', 'refund', 'case_open', 'top_up', 'skin_buy', 'skin_sell')
);
ALTER TABLE transactions DROP CONSTRAINT IF EXISTS transactions_skin_amount_valid;
ALTER TABLE transactions ADD CONSTRAINT transactions_skin_amount_valid
    CHECK ((type <> 'skin_buy' OR amount < 0) AND (type <> 'skin_sell' OR amount > 0));

CREATE TABLE IF NOT EXISTS skin_operations (
    user_id BIGINT NOT NULL REFERENCES users (id),
    request_id UUID NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('buy', 'sell', 'upgrade')),
    payload JSONB NOT NULL,
    result JSONB NOT NULL,
    PRIMARY KEY (user_id, request_id)
);

INSERT INTO items (skin_number, code, model, name, rarity) VALUES
    (1,  'slate',       'Пистолет «Кобальт»', 'Сланец', 'consumer'),
    (2,  'fieldnote',   'ПП «Вектор»', 'Полевой журнал', 'consumer'),
    (3,  'chalk',       'Карабин «Рубеж»', 'Белый мел', 'consumer'),
    (4,  'sandstorm',   'Винтовка «Дозор»', 'Песчаник', 'consumer'),
    (5,  'carbon',      'Дробовик «Кварц»', 'Угольная сетка', 'consumer'),
    (6,  'ara_blue',    'Карабин «Рубеж»', 'Арктический след', 'industrial'),
    (7,  'cyanprint',   'Пистолет «Кобальт»', 'Чертёж', 'industrial'),
    (8,  'lagoon',      'Дробовик «Кварц»', 'Лагуна', 'industrial'),
    (9,  'icefield',    'Винтовка «Дозор»', 'Ледяное поле', 'industrial'),
    (10, 'seaglass',    'ПП «Вектор»', 'Морское стекло', 'industrial'),
    (11, 'deep_current','Винтовка «Дозор»', 'Глубокое течение', 'military'),
    (12, 'night_signal','ПП «Вектор»', 'Ночной сигнал', 'military'),
    (13, 'navycode',    'Карабин «Рубеж»', 'Военный шифр', 'military'),
    (14, 'circuit',     'Пистолет «Кобальт»', 'Синий контур', 'military'),
    (15, 'reef',        'Дробовик «Кварц»', 'Полуночный риф', 'military'),
    (16, 'amethyst',    'Пистолет «Кобальт»', 'Аметистовая грань', 'restricted'),
    (17, 'violet_arc',  'Карабин «Рубеж»', 'Фиолетовая дуга', 'restricted'),
    (18, 'astral',      'Винтовка «Дозор»', 'Астральный атлас', 'restricted'),
    (19, 'inkwave',     'Дробовик «Кварц»', 'Чернильная волна', 'restricted'),
    (20, 'ultraviolet', 'ПП «Вектор»', 'Ультрафиолет', 'restricted'),
    (21, 'sakura',      'Пистолет «Кобальт»', 'Розовый оникс', 'classified'),
    (22, 'magenta',     'ПП «Вектор»', 'Малиновый неон', 'classified'),
    (23, 'horizon',     'Карабин «Рубеж»', 'Розовый горизонт', 'classified'),
    (24, 'orchid',      'Винтовка «Дозор»', 'Дикая орхидея', 'classified'),
    (25, 'bubble',      'Дробовик «Кварц»', 'Сладкий разлом', 'classified'),
    (26, 'redshift',    'Винтовка «Дозор»', 'Красное смещение', 'covert'),
    (27, 'furnace',     'Дробовик «Кварц»', 'Плавильня', 'covert'),
    (28, 'ember',       'Карабин «Рубеж»', 'Уголёк', 'covert'),
    (29, 'redline',     'ПП «Вектор»', 'Багряный маяк', 'covert'),
    (30, 'vermilion',   'Пистолет «Кобальт»', 'Киноварь', 'covert'),
    (31, 'dawn',        'Клинок «Люмен»', 'Первый луч', 'extraordinary'),
    (32, 'gilded',      'Клинок «Эхо»', 'Позолота', 'extraordinary'),
    (33, 'scarab',      'Клинок «Коготь»', 'Янтарный скарабей', 'extraordinary'),
    (34, 'crownlight',  'Клинок «Грань»', 'Свет короны', 'extraordinary'),
    (35, 'sunfall',     'Клинок «Зенит»', 'Падение солнца', 'extraordinary')
ON CONFLICT (code) DO NOTHING;

WITH tiers(rarity, first_price, last_price) AS (
    VALUES ('consumer', 5, 54), ('industrial', 60, 450), ('military', 480, 2800),
           ('restricted', 3000, 14000), ('classified', 15000, 65000),
           ('covert', 70000, 300000), ('extraordinary', 320000, 1500000)
), wearings(wear, grade) AS (
    VALUES ('BS', 0), ('WW', 1), ('FT', 2), ('MW', 3), ('FN', 4)
)
INSERT INTO skin_variants (code, item_id, wear, startrack, price)
SELECT i.code || '_' || lower(w.wear) || CASE WHEN st.active THEN '_st' ELSE '' END,
       i.id, w.wear, st.active,
       t.first_price + (t.last_price - t.first_price)
           * (((i.skin_number - 1) % 5) * 5 + w.grade + CASE WHEN st.active THEN 25 ELSE 0 END) / 49
  FROM items i JOIN tiers t ON t.rarity = i.rarity
 CROSS JOIN wearings w CROSS JOIN (VALUES (false), (true)) st(active)
ON CONFLICT (code) DO NOTHING;

COMMIT;
