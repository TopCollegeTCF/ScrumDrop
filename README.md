# ScrumDrop

ScrumDrop — учебный командный проект по разработке веб-приложения для открытия кейсов с виртуальными предметами. Вдохновились механикой открытия кейсов на [Musor Drop](https://musordrop.ru/musor-drop-cs2).

## Цель продукта

Создать веб-приложение, в котором пользователь может выбрать кейс, посмотреть возможные награды, открыть его и получить случайный предмет в свой инвентарь.

## Первая версия

- Каталог кейсов со списком возможных предметов и их редкостью.
- Открытие кейса со случайным выбором предмета и показом результата.
- Личный инвентарь с выпавшими предметами.
- История открытых кейсов.

## Стек

Node.js 22.18+ и TypeScript (без сборки), Express 5, PostgreSQL 16, Redis 7 (необязателен), фронтенд на чистых JavaScript и CSS.

## Запуск

Весь сайт в Docker — одна команда из корня репозитория:

```powershell
docker compose up -d --build
```

Сайт откроется на http://localhost:3000. Сервер сам создаст таблицы и справочники, данные базы хранятся в томе Docker `scrumdrop_pgdata`. Первый администратор: `docker compose exec app npm run admin -- create admin admin@example.com`.

Для разработки (сервер на своём компьютере с перезапуском при изменениях) — см. [server/README.md](server/README.md).

## Публикация на хостинге

Проект запускается по `docker-compose.yml`: сервис `app` — сайт (порт 3000, его и нужно открыть наружу), `postgres` и `redis` — внутренние сервисы. На netrun.io и похожих платформах достаточно загрузить репозиторий; если платформа спрашивает, какой сервис публичный, — выберите `app`. Пароль базы можно задать секретом `POSTGRES_PASSWORD`.

## База данных

Схема PostgreSQL, стартовые игры и инструкция запуска — в [db/README.md](db/README.md).

## Команда

- [HoMaX](https://github.com/nictomist1-arch)
- [DozFire-College](https://github.com/DozFire-College)
- [Efka](https://github.com/500EFKA500)
- [stupiqplonde](https://github.com/stupiqplonde)

## Работа команды

[План спринта на 10 дней](docs/sprint/README.md) · [Задачи четырёх участников](docs/sprint/tracks) · [Исходник интерактивного прототипа](docs/prototype/index.html)

![Эскиз каталога и открытия кейса](docs/sprint/sketches/cases.png)
