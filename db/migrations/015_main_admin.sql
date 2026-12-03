-- ScrumDrop · 015: главный администратор
--
-- Главный администратор — первый администратор проекта. На хостинге (netrun) это аккаунт,
-- который сервер создаёт из секретов ADMIN_USERNAME, ADMIN_EMAIL и ADMIN_PASSWORD при первом
-- запуске. Другие администраторы не могут снять с него права: это запрещает и сервер,
-- и сама база (ограничение users_main_admin_is_admin ниже).
--
-- Главный администратор всегда один (индекс users_one_main_admin). Передать статус другому
-- администратору можно только из консоли сервера: npm run admin -- main <логин или почта>.
--
-- Для уже работающего сайта главным становится аккаунт, созданный из секретов ADMIN_USERNAME
-- (самый первый такой), а если его нет — администратор с наименьшим id.
-- Файл можно выполнить повторно.

BEGIN;

ALTER TABLE users ADD COLUMN IF NOT EXISTS is_main_admin BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS users_one_main_admin ON users (is_main_admin) WHERE is_main_admin;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_main_admin_is_admin;
ALTER TABLE users
    ADD CONSTRAINT users_main_admin_is_admin CHECK (NOT is_main_admin OR role = 'admin');

COMMENT ON COLUMN users.is_main_admin IS
    'Главный администратор: права нельзя снять из админ-панели; передаётся только командой npm run admin -- main';

UPDATE users SET is_main_admin = TRUE
 WHERE NOT EXISTS (SELECT 1 FROM users WHERE is_main_admin)
   AND id = (
       SELECT u.id
         FROM users u
         LEFT JOIN LATERAL (
              SELECT min(a.id) AS first_action
                FROM admin_actions a
               WHERE a.target_user_id = u.id
                 AND a.action = 'role_change'
                 AND a.admin_id IS NULL
                 AND a.reason = 'Секреты ADMIN_USERNAME и ADMIN_PASSWORD'
                 AND a.details->>'created' = 'true'
         ) s ON TRUE
        WHERE u.role = 'admin'
        ORDER BY s.first_action ASC NULLS LAST, u.id ASC
        LIMIT 1
   );

COMMIT;
