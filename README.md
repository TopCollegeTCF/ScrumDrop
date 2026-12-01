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

- **Сервер:** Node.js 22.18+, TypeScript (запускается напрямую, без сборки), Express 5.
- **Хранилища:** PostgreSQL 16 (источник истины) и Redis 7 (кэш каталога и общий rate limit).
- **Фронтенд:** ванильные JavaScript и CSS, без сборщика; сервер отдаёт `frontend/` как статику.
- **Тесты:** встроенный `node:test`, интеграционные тесты работают на временной базе PostgreSQL.

## Запуск

```powershell
docker compose up -d          # из корня репозитория: PostgreSQL + Redis
cd server
npm install
npm run dev                    # http://localhost:3000
```

Сервер сам применяет миграции и сиды при старте. Redis необязателен: если он недоступен, сервер продолжит работать с локальным ограничением частоты запросов и без кэша каталога. Настройки — в [server/.env.example](server/.env.example), подробности — в [server/README.md](server/README.md).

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
