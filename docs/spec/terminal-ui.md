<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# TUI Implementation Details

TUI built with `@oh-my-pi/pi-tui` (pinned exact, imported through package SUBPATHS only — `src/tui/pi.ts` is the sole module allowed to name the package). Terminal chat interface with integrated asset viewer. Run: `bun run src/tui/app.ts` (backend on default port 3000).

## Implemented

- Entry `src/tui/app.ts` — `createTUIApp()` factory behind an `import.meta.main` guard; a pi-tui `TUI` over `ProcessTerminal`, with an `AppShell` root component (chat column + optional 30 % asset sidebar + one-row status bar). Escape/q/Ctrl+C quits (Esc closes open overlays first; q quits only while no text field is typing). Resize is handled by the engine — the shell re-reads `terminal.rows` every render, so the status message survives repaints and resizes.
- Chat: `src/tui/chat/` (`index.ts`, `api.ts`, `display.ts`, `commands.ts`, `types.ts`, plus pi-tui-era `input-field.ts` and `transcript.ts`) — scrollable history (follow-tail `ScrollView`), `setChatId()`, asset loading per chat. Slash-command completion strip above the input fetches from `GET /api/v1/commands`; Tab cycles matches, Enter commits the highlighted one. When a single command matches, or once the command name is settled (a space typed), the strip shows the command's named-argument usage — the valve vocabulary the registry advertises (`--style (clear|concise|…, default clear)`) or, for `/regen`, its action ids. Enter in the input sends; Shift+Enter inserts a newline (multi-line pi `Editor` — `src/tui/chat/input-field.ts:19-22`). Branch/side-channel verbs `/fork`, `/branches`, `/switch`, `/split`, `/reunite` and `/side` call the shipped REST routes; `/branches` renders numbered rows that `/switch <n|name|id>` selects. `/branch help` prints the vocabulary and notes that branch merge/delete are web-only (the shipped `/branch merge` alias remains).
- Regenerate with style (FEAT-style-picker port): the web style-picker dropdown is deliberately NOT ported as an overlay. The TUI affordance is the completion strip's usage hint plus typed commands — `/regen try-again|add-details|more-concise` (the backend usage menu lists the ids on an unqualified `/regen`) and `/rewrite --style <style>` (vocabulary shown in the hint from the advertised valves). Rationale: the TUI's interaction idiom for commands is the one-row status-bar hint strip; a full-screen overlay picker for a message-scoped action would outweigh the action itself, and the hint approach is data-driven off `GET /api/v1/commands` (no drift) with the `/regen` action ids parity-pinned against the backend in `chat/commands.test.ts`.
- Asset view `src/tui/asset-view.ts` — right sidebar (30 % width); Left/Right arrow keys cycle through linked assets while the sidebar is visible and the chat input is not typing; shows name, type, MIME, size, creation date, and alt text. Enter attaches the highlighted asset.
- Chat picker `src/tui/chat-picker.ts` — full-screen overlay (F1) listing the user's chats from `GET /api/v1/chats`; Enter selects and hides it, routing through `ChatWidget.setChatId()`; `c` opens an inline create-chat prompt (Esc cancels the prompt without closing the picker), `s` toggles between most-recent and name-ascending sort, and the highlighted row previews the selected chat.
- Harness overlay `src/tui/harness/index.ts` — full-screen overlay (F3); Up/Down navigates runs, Enter loads detail; refreshes on every toggle.
- Models overlay `src/tui/models-overlay.ts` — full-screen admin overlay (F6); three-level drill-down: roles → providers → models; shows `source` diagnostic per row; also surfaces provider health and a per-provider connection-test action (`p`), `c` clears a role override, `r` rescans.
- Provider-health status segment — live health segment in the status bar (rightmost); `GET /api/v1/providers` requires no auth; refreshed on startup and on every F5.
- Diagnostics overlay (F5) reports the terminal inline-image protocol (`src/tui/diagnostics-overlay.ts:104`) from the env-only probe (`src/tui/image-protocol.ts:31-42` — `kitty`/`iterm2`/`sixel`/`none`, no terminal query escapes). Rendering exists only as the asset sidebar's explicit `p` preview (`src/tui/asset-view.ts:206-209,236-269`): PNG bytes are encoded inline for kitty/iTerm2 and sixel via `encodeSixelNow` (`previewForProtocol`, `src/tui/image-preview.ts:145-165`; encoder re-exported at `src/tui/pi.ts:29`); none, non-PNG assets, and sixel payloads without PNG IHDR dimensions fall back to a one-line raw-URL message (`src/tui/asset-view.ts:246-260,277-281`).
- Harness settings pane (`src/tui/harness/settings-actions.ts:87-105,141-147,186-191`): enabling DANGEROUS repo access requires an explicit `y` confirmation before the draft is armed; saving still applies the patch.
- `/quota` is an alias for generation status (`src/tui/chat/index.ts:768-772`, dispatching to `generationStatusFlow` at `src/tui/chat/index.ts:924-950`).
- Custom global keybindings via `[tui].keymap` — `src/tui/app-keys.ts` (`TUI_KEY_DEFAULTS`, `setTuiKeymap`, `tuiKeyFor`), applied at `src/tui/app.ts:303`; the help overlay reflects remapped keys.
- Shared component plumbing: `src/tui/pi.ts` (package facade), `src/tui/ansi.ts` (blessed-tag → ANSI conversion for the untouched display formatters), `src/tui/menu.ts` (list component used by the fullscreen overlays), `src/tui/frame.ts` (bordered-frame helper).
- Integration: `GET /api/v1/assets?entity_type=chat&entity_id=…` (asset service), `POST/GET /api/v1/chats/:id/messages` (assistant service), `GET /api/v1/commands` (slash-command registry), `GET /api/v1/providers` (public health), `GET /api/v1/harness/runs` (harness run list), `GET /api/v1/harness/runs/:runId` (harness run detail), `GET /api/v1/harness/stats` (harness aggregate stats); base URL from `LOOP_LORE_API_BASE_URL` env or `http://localhost:3000`.

## Platform notes

- Resize works cross-platform (handled by the pi-tui engine; no blessed limitation anymore).
- Mouse: the fullscreen overlays (chat picker, harness, models) get SGR mouse reporting via pi-tui automatically; the inline chat/asset views are selection-first (no mouse) — mouse support beyond the overlays remains aspirational.
- Windows: pi-tui handles ConPTY; the prebuilt `@oh-my-pi/pi-natives` platform packages are required (installed automatically).

## Not implemented / aspirational

- Theming beyond pi-tui defaults, mouse on the inline chat list, thumbnails, split views beyond the chat/sidebar split. (Command/prompt history is implemented: the chat input is pi-tui's multi-line `Editor` with Up/Down prompt history — `src/tui/chat/input-field.ts:7-11,19-22`.)

## Epics

- `.plan/epics/epic-terminal-ui.md`
