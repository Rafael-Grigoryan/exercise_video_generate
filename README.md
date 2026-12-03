# Exercise Video Studio

Личное веб-приложение для пакетной генерации обучающих видео упражнений с помощью AI-видеомоделей.
Фронтенд — чистый HTML/CSS/JS (ES-модули, без сборщика), бэкенд — Vercel Functions, файлы — Vercel Blob,
данные — Neon Postgres.

> Статус: **этап 1** — каркас, авторизация, БД и миграции, Blob, импорт и список упражнений.

## Настройка в Vercel

1. **Проект.** Импортируйте репозиторий в Vercel (Framework Preset: *Other*). Настройки сборки берутся из `vercel.json`.
2. **Neon Postgres.** *Storage → Create Database → Neon* (бесплатный тариф) → подключите к проекту.
   Vercel сам добавит `DATABASE_URL`.
3. **Vercel Blob.** *Storage → Create → Blob* → подключите к проекту. Vercel добавит `BLOB_READ_WRITE_TOKEN`.
4. **Переменные окружения** (*Settings → Environment Variables*), см. `.env.example`:

   | Переменная | Назначение |
   |---|---|
   | `APP_PASSWORD` | пароль входа |
   | `SESSION_SECRET` | секрет подписи cookie, ≥ 32 символов (`openssl rand -hex 32`) |
   | `DATABASE_URL` | Neon (добавляется автоматически) |
   | `BLOB_READ_WRITE_TOKEN` | Blob (добавляется автоматически) |
   | `MAX_DAILY_SPEND_USD` | лимит оценочных расходов за скользящие 24 часа |
   | `GEMINI_API_KEY`, `AI_GATEWAY_API_KEY`, `FAL_KEY` | ключи провайдеров (этапы 2–4) |

5. **Миграции.** Локально: `vercel env pull .env.local`, затем `npm run migrate`.
   Скрипт применяет `db/migrations/*.sql` по порядку, каждую один раз (учёт в `schema_migrations`).

## Локальный запуск

```bash
npm install
vercel link && vercel env pull .env.local   # подтянуть переменные из Vercel
npm run migrate
vercel dev                                   # http://localhost:3000
```

Без Vercel CLI: `npm run dev:local` — лёгкий сервер, который отдаёт `public/` и прогоняет `/api/*`
через тот же обработчик. Для полностью локальной БД можно использовать обычный Postgres:
`DATABASE_URL=postgres://…` + `DB_DRIVER=pg`.

Тесты: `npm test`.

## Деплой

`git push` в ветку, подключённую к Vercel (или `vercel --prod`). После изменения схемы — `npm run migrate`.

## Архитектура

- **Одна функция `api/[...path].js`** обслуживает все `/api/*` (на Hobby ограничено число функций в деплое);
  маршруты регистрируются в `api/_lib/routes/*`. `maxDuration: 300`.
- **Авторизация:** один пароль → подписанная HttpOnly cookie (HMAC-SHA256, 30 дней). Смена `APP_PASSWORD`
  разлогинивает все сессии. Все эндпоинты, кроме входа, проверяют cookie. Изменяющие запросы принимают только
  `application/json` (защита от CSRF).
- **Картинки** загружаются из браузера напрямую в Blob (client upload через `/api/blob/upload`), минуя
  лимит 4.5 MB на тело функции.
- **Без сборщика:** браузерные библиотеки (`@vercel/blob/client`, `fflate`) один раз собраны в
  `public/vendor/` командой `npm run vendor` (нужно только после обновления этих пакетов).

```
api/[...path].js        единая функция-роутер
api/_lib/               db, auth, blob, router, importer, routes/
db/migrations/          SQL-миграции
public/                 index.html, css/, js/ (app.js, views/, lib/), vendor/
scripts/                migrate.js, dev-server.js, vendor.js
test/                   node --test
```

## Импорт упражнений

- Файл JSON — один объект или массив. Обязательные поля: `name`, `description`, `instructions`.
- `slug` генерируется из `name` (kebab-case) и служит ключом: повторный импорт обновляет запись,
  перед импортом показывается, что изменится. Исходный объект хранится целиком в `raw_json`.
- Картинки привязываются по префиксу имени файла: `back-hyperextension.jpg`, `back-hyperextension-2.png`.
  Непривязанные можно назначить вручную (при импорте или позже в списке «Непривязанные картинки»).
- `back_issue_restrictions[].recommendation` → требования к технике: попадут в промпт (`{{safety_notes}}`)
  и в чек-лист проверки видео.
