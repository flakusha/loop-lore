<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Docs rust and config schema on build

**Status:** In Progress
**Priority:** low
**Effort:** Small
**Epic:** epic-docs-reconciliation
**Tags:** docs
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Promoted from REVIEW-ticket-gaps-1216.md (proposed filing 5, P3).

Problem/Evidence:

- Rust docs are not built: no `docs:rust` leg (`cargo doc -p loop-lore-native -p loop-lore-egui --no-deps`) in `docs:build`/CI.
- Optional leg: `config:generate-schema` JSON schemas are not emitted into `docs/reference/` with a sidebar entry.

**Context:**

`docs:build` published neither Rust API documentation nor the generated config JSON schema, so both were unreachable from the deployed docs site. This ticket adds `docs:rust` and `docs:config-schema` legs to `docs:build` plus sidebar entries, reusing the existing `config:generate-schema` generator; CI workflow edits and a docs-build gate in PR checks are out of scope.

**Acceptance Criteria:**

- [x] `docs:rust` (`cargo doc -p loop-lore-native -p loop-lore-egui --no-deps`) wired into `docs:build`/CI.
- [x] Optional leg decided: `config:generate-schema` JSON schemas emitted into `docs/reference/` plus sidebar entry, or explicitly deferred here.

**Implementation (worktree `tree/docs-rust-config-1216`, branch `docs-rust-config-1216`, base `cdd6f57d7`):**

- `docs:rust` added to `package.json` and wired into `docs:build` (after `openapi:md`, before VitePress). It runs `cargo doc -p loop-lore-native -p loop-lore-egui --no-deps --target-dir .tmp/rustdoc-target`, then copies `.tmp/rustdoc-target/doc/.` into `docs/public/rustdoc/` (gitignored). Explicit `--target-dir` keeps the copy source deterministic when `CARGO_TARGET_DIR` is set in the environment (observed locally: `CARGO_TARGET_DIR=/tmp/cargo`, default output under `$CARGO_TARGET_DIR/doc/<crate>/`). `docs/public/` is what VitePress copies into `dist/`, so rustdoc is served at `/rustdoc/loop_lore_native/index.html` on the deployed site; a sidebar entry under Reference links to it.
- Verified locally first: `cargo doc -p loop-lore-native -p loop-lore-egui --no-deps` exit 0 in ~3.7s (default target) and ~4.9s (fresh `.tmp/rustdoc-target`); 3 pre-existing `rustdoc::private_intra_doc_links` warnings in `loop-lore-egui` (`lib.rs:10`, `context.rs:26`, `context.rs:65`), no errors. Package names confirmed via `cargo metadata --no-deps --format-version 1`.
- `docs:config-schema` added reusing the existing generator (no new generator written): runs `config:generate-schema` (writes tracked `schemas/loop-lore-config.schema.json`, verified byte-identical/exit 0), copies it to `docs/reference/config-schema.json` (gitignored, `openapi.json` precedent) and mirrors to `docs/public/reference/config-schema.json` (gitignored) because VitePress only copies `docs/public/` into `dist/` — verified empirically: first full `docs:build` put `config-schema.json` in the source tree but not in `dist/reference/`; after the mirror it is present in `dist/`. Sidebar entry `Config Schema -> /reference/config-schema.json` added in `docs/.vitepress/config.mts`.
- `docs:build` wired: `bun run openapi && bun run openapi:md && bun run docs:config-schema && bun run docs:rust && giwt plan sync-docs && bun scripts/build/split-plan-gen.ts && bunx vitepress build docs` — ran end-to-end locally, exit 0 (~29-33s), `dist/rustdoc/loop_lore_native/` and `dist/reference/config-schema.json` both present. `bun run docs:paths` exit 0; dprint clean on `package.json` + `config.mts`.
- CI note: `.github/workflows/deploy.yml` already runs `bun run docs:build` on push to dev, so both legs flow into the deployed site with no workflow change. Wiring a docs-build/freshness gate into `pr-checks.yml`/`ci.yml` is out of scope here (separate gap in REVIEW-docs-onbuild-1216 rec 3).

git issue: 189638d
