<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

[![EN](https://img.shields.io/badge/EN-blue)](../../README.md)
[![中文](https://img.shields.io/badge/中文-blue)](README.zh.md)
[![Español](https://img.shields.io/badge/Español-blue)](README.es.md)
[![日本語](https://img.shields.io/badge/日本語-blue)](README.ja.md)
[![한국어](https://img.shields.io/badge/한국어-blue)](README.ko.md)
[![Русский](https://img.shields.io/badge/Русский-blue)](README.ru.md)
[![Français](https://img.shields.io/badge/Français-blue)](README.fr.md)

# loop-lore

**LLM RPG-чат и не только.**

Вдохновлено:

- [SillyTavern](https://github.com/SillyTavern/SillyTavern)
- [Odysseus](https://github.com/pewdiepie-archdaemon/odysseus)
- [Open WebUI](https://github.com/open-webui/open-webui)

loop-lore перестраивает ядро — персонажей, чаты, лорбуки, мульти-бэкенд LLM —
на здоровой основе:

- **TypeScript + Bun** — фронтенд и сервер транспилируются Bun (без
  предварительной компиляции); нативные этапы Rust/WASM опциональны и
  включаются явно
- **База данных** — `bun:sqlite` локально через Kysely (`src/db/index.ts`
  `createSqliteDialect`); PostgreSQL существует только как значение
  перечисления `DbType`, подключение диалекта ещё не реализовано
- **TUI-режим** — терминальный интерфейс на pi-tui (браузер не нужен)
- **Web UI** — htmx + Alpine.js (лёгкий; `bun run dev`/`build` запускают сборку
  фронтенда через `scripts/build-frontend.mjs`)
- **Ассеты** — изображения/аудио/видео полиморфно связаны с любой сущностью
- **Ассистент** — помощь пользователю (идеи, предложения, устранение неполадок)
- **Чистый код** — маленькие файлы, строгая типизация, контроль размера
  (`scripts/check-file-size.ts --strict`)

Слои системы, принципы проектирования и ключевые решения описаны в
[`docs/spec/architecture.md`](../../docs/spec/architecture.md). Авторитетным
источником структуры проекта являются `src/` и [`AGENTS.md`](../../AGENTS.md)
— перечни каталогов в этом README устаревают за несколько дней.

Статус функций — в `.plan/epics-index.md`, активная работа — в
`.plan/priority-matrix.md`
(сгенерированные артефакты вне git; перегенерируйте их командой
`bun run plan:artifacts`) — статусы здесь не дублируются. В свежем клоне их может
не быть.

## Ветки

- `dev` — основная ветка интеграции; вся работа попадает сюда через
  `giwt finalize`.
- `stg` — стабильная контрольная точка на `dev`; только patch-исправления
  (удалённая ссылка).
- `master` — только готовые релизы; продвижение тегами, без прямых коммитов.

Полная политика: [`docs/meta/workflow.md`](../../docs/meta/workflow.md) — уровни веток
связаны ссылкой, а не дублируются.

---

## Быстрый старт

```bash
# Предварительные требования: Bun (https://bun.sh)
bun install
bun run db:migrate

# Запустить веб-сервер
bun run dev

# Запустить TUI (в отдельном терминале)
bun run tui

# Запустить все проверки (набор гейтов check)
bun run check

# Запустить тесты
bun run test:unit
```

Полное руководство: [`docs/guide/getting-started.md`](../../docs/guide/getting-started.md).

## Состояние и экземпляры

Данные времени выполнения живут в XDG-каталоге состояния
(`~/.local/state/loop-lore`), по подкаталогу на экземпляр — никогда в репозитории.
`bun run start --instance demo` (или `LOOP_LORE_INSTANCE=demo`) изолирует вторую
копию; явные пути (`LOOP_LORE_DB_PATH`, …) перекрывают всё. Подробности:
[`docs/guide/state-and-instances.md`](../../docs/guide/state-and-instances.md).

---

## Документация

- [`docs/README.md`](../../docs/README.md) — Хаб документации (философия, полный указатель)
- [`docs/spec/`](../../docs/spec/) — Основные спецификации (архитектура, персонажи, чат, RPG, шифрование, телеметрия, …)
- [`docs/frontend/`](../../docs/frontend/) — UX-спецификации (компоненты, чат, галерея, персонажи, …)
- [`docs/guide/`](../../docs/guide/) — Руководства пользователя (установка, первый чат, галерея, персонажи, миры, персоны, настройки)
- [`docs/reference/`](../../docs/reference/) — Справочная документация (API-поверхность)
- [`docs/ideas/`](../../docs/ideas/) — Идеи и предложения по дизайну
- [`docs/meta/`](../../docs/meta/) — Исследования, оценки, обзоры, рабочий процесс
- [`docs/i18n/`](../i18n/) — Локализованные переводы README
- [`.plan/`](../../.plan/) — Отслеживание задач (авторитетный источник активной работы)
- [`.agents/references/`](../../.agents/references/) — Соглашения по коду (запрещённые паттерны, рекомендации)
- [`AGENTS.md`](../../AGENTS.md) — Инструкции для агентов и обзор проекта

---

## Лицензия

LGPL-3.0-or-later (основной код), MIT (документация), Apache-2.0 OR MIT (плагины)\
Полные тексты см. в [LICENSE](../../LICENSE) и [LICENSES/](../../LICENSES/).
