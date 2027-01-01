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

**Chat RPG con LLM y más.**

Inspirado por:

- [SillyTavern](https://github.com/SillyTavern/SillyTavern)
- [Odysseus](https://github.com/pewdiepie-archdaemon/odysseus)
- [Open WebUI](https://github.com/open-webui/open-webui)

loop-lore reconstruye el núcleo — personajes, chats, lorebooks, LLM
multi-backend — sobre una base sólida:

- **TypeScript + Bun** — el frontend y el servidor se transpilan con Bun (sin
  compilación anticipada); las etapas nativas Rust/WASM son opcionales y opt-in
- **Base de datos** — `bun:sqlite` local vía Kysely (`src/db/index.ts`
  `createSqliteDialect`); PostgreSQL solo existe como valor del enum `DbType`,
  sin cableado de dialecto todavía
- **Modo TUI** — interfaz de terminal basada en pi-tui (sin navegador)
- **Web UI** — htmx + Alpine.js (ligero; `bun run dev`/`build` ejecutan la
  compilación del frontend vía `scripts/build-frontend.mjs`)
- **Recursos** — imágenes/audio/vídeo vinculados polimórficamente a cualquier entidad
- **Asistente** — ayuda enfocada al usuario (ideas, sugerencias, solución de problemas)
- **Código limpio** — archivos pequeños, tipos estrictos, control de tamaño
  (`scripts/check-file-size.ts --strict`)

Las capas del sistema, principios de diseño y decisiones clave se encuentran en
[`docs/spec/architecture.md`](../../docs/spec/architecture.md). La fuente
autoritativa para la estructura del proyecto es `src/` y
[`AGENTS.md`](../../AGENTS.md); los listados de directorios en este README
quedarían obsoletos en pocos días.

El estado de las funcionalidades vive en `.plan/epics-index.md` y el trabajo
activo en `.plan/priority-matrix.md` — artefactos
generados y no rastreados; regenéralos con `bun run plan:artifacts`. Los estados
no se duplican aquí. Ambos pueden faltar en un clon nuevo.

## Ramas

- `dev` — rama de integración por defecto; todo el trabajo aterriza aquí vía
  `giwt finalize`.
- `stg` — punto de control estable sobre `dev`; solo correcciones de parche
  (referencia remota).
- `master` — solo versiones finalizadas; promoción por etiqueta, nunca commits
  directos.

Política completa: [`docs/meta/workflow.md`](../../docs/meta/workflow.md) — los
niveles de rama se enlazan, no se duplican.

---

## Inicio rápido

```bash
# Prerrequisitos: Bun (https://bun.sh)
bun install
bun run db:migrate

# Iniciar servidor web
bun run dev

# Iniciar TUI (terminal separada)
bun run tui

# Ejecutar todas las verificaciones (suite de compuertas de check)
bun run check

# Ejecutar tests
bun run test:unit
```

Guía completa: [`docs/guide/getting-started.md`](../../docs/guide/getting-started.md).

## Estado e instancias

Los datos de ejecución viven en el directorio de estado XDG
(`~/.local/state/loop-lore`), un subdirectorio por instancia — nunca en el
repositorio. `bun run start --instance demo` (o `LOOP_LORE_INSTANCE=demo`)
aísla una segunda copia; las rutas explícitas (`LOOP_LORE_DB_PATH`, …) lo
sobrescriben todo. Detalles:
[`docs/guide/state-and-instances.md`](../../docs/guide/state-and-instances.md).

---

## Documentación

- [`docs/README.md`](../../docs/README.md) — Centro de documentación (filosofía, índice completo)
- [`docs/spec/`](../../docs/spec/) — Especificaciones del núcleo (arquitectura, personajes, chat, RPG, cifrado, telemetría, …)
- [`docs/frontend/`](../../docs/frontend/) — Especificaciones UX (componentes, chat, galería, personajes, …)
- [`docs/guide/`](../../docs/guide/) — Guías de usuario (instalación, primer chat, galería, personajes, mundos, personas, ajustes)
- [`docs/reference/`](../../docs/reference/) — Documentos de referencia (superficie API)
- [`docs/ideas/`](../../docs/ideas/) — Ideas de diseño y propuestas
- [`docs/meta/`](../../docs/meta/) — Investigación, evaluaciones, revisiones, flujo de trabajo
- [`docs/i18n/`](../i18n/) — Traducciones localizadas del README
- [`.plan/`](../../.plan/) — Seguimiento de tareas (fuente de verdad del trabajo activo)
- [`.agents/references/`](../../.agents/references/) — Convenciones de código (patrones prohibidos, recomendaciones)
- [`AGENTS.md`](../../AGENTS.md) — Instrucciones para agentes y visión general del proyecto

---

## Licencia

LGPL-3.0-or-later (código core), MIT (docs), Apache-2.0 OR MIT (plugins)\
Ver [LICENSE](../../LICENSE) y [LICENSES/](../../LICENSES/) para textos completos.
