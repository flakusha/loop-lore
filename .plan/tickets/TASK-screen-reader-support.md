<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Screen Reader Support

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Status Note:** closed 2027-01-01 (next-0101f lanes A + A2) — core screen-reader slice landed (`src/frontend/battle/panel-live.ts:23-43`, `src/frontend/vn/choice-cards-render.ts:44-45`, `src/frontend/alpine/game-canvas/a11y.ts:16-24`, `src/views/layout.html:79,93-104,116`, `src/views/search.html:20,206-207`), views/admin heading hierarchy fixed in lane A (`f78063a0e`), settings heading hierarchy fixed in lane A2; every acceptance criterion is now checked.
**Priority:** P0 — Critical
**Effort:** Medium
**Epic:** epic-accessibility-input

## Summary

Implement screen reader support with ARIA labels, live regions, semantic HTML, and screen reader announcements. Required for WCAG 2.1 AA compliance.

## Acceptance Criteria

- [x] ARIA labels on all interactive elements
- [x] Live regions for dynamic content
- [x] Semantic HTML structure
- [x] Alt text for images/icons
- [x] Screen reader announcements for state changes
- [x] Heading hierarchy in settings/admin sections: page views use one `<h1>` (`src/views/settings.html:23`, `src/views/admin.html:14`) while panels start at `<h3>` (`src/components/settings/keys-panel.html:80,119,148`, `src/components/settings/notifications-panel.html:10,18`, `src/components/admin/health-panel.html:14`), skipping `<h2>`.
- [x] Landmark regions

## Implementation Details

### ARIA Labels

```html
<!-- Button with ARIA label -->
<button aria-label="Close dialog" aria-describedby="dialog-title">
  <span aria-hidden="true">×</span>
</button>

<!-- Input with ARIA label -->
<label for="chat-input">Message</label>
<input
  id="chat-input"
  type="text"
  aria-required="true"
  aria-invalid="false"
  aria-describedby="chat-input-help"
>
<span id="chat-input-help">Press Enter to send</span>

<!-- Icon button with ARIA label -->
<button aria-label="Toggle sidebar">
  <span aria-hidden="true">☰</span>
</button>
```

### Live Regions

```html
<!-- Polite announcements (non-urgent) -->
<div
  aria-live="polite"
  aria-atomic="true"
  class="sr-only"
  id="status-announcer"
>
  <!-- Dynamic content announced here -->
</div>

<!-- Assertive announcements (urgent) -->
<div
  aria-live="assertive"
  aria-atomic="true"
  class="sr-only"
  id="error-announcer"
>
  <!-- Error messages announced here -->
</div>

<!-- Status updates -->
<div
  aria-live="polite"
  aria-atomic="true"
  class="sr-only"
  id="battle-announcer"
>
  <!-- Battle state changes announced here -->
</div>
```

### Semantic HTML

```html
<!-- Proper heading hierarchy -->
<h1>Application Title</h1>
<h2>Section Title</h2>
<h3>Subsection Title</h3>

<!-- Landmark regions -->
<header role="banner">
  <nav aria-label="Main navigation">...</nav>
</header>

<main role="main">
  <article>
    <h2>Chat Messages</h2>
    <section aria-label="Message list">...</section>
  </article>
</main>

<aside role="complementary">
  <nav aria-label="Sidebar navigation">...</nav>
</aside>

<footer role="contentinfo">...</footer>
```

### Screen Reader Utility Functions

```typescript
// src/frontend/a11y/screen-reader.ts
export class ScreenReaderManager {
  private statusAnnouncer: HTMLElement;
  private errorAnnouncer: HTMLElement;

  constructor() {
    this.statusAnnouncer = document.getElementById("status-announcer",)!;
    this.errorAnnouncer = document.getElementById("error-announcer",)!;
  }

  // Announce status change
  announceStatus(message: string,): void {
    this.statusAnnouncer.textContent = message;
  }

  // Announce error
  announceError(message: string,): void {
    this.errorAnnouncer.textContent = message;
  }

  // Announce battle event
  announceBattle(message: string,): void {
    const announcer = document.getElementById("battle-announcer",);
    if (announcer) {
      announcer.textContent = message;
    }
  }

  // Announce navigation
  announceNavigation(message: string,): void {
    this.statusAnnouncer.textContent = `Navigated to ${message}`;
  }

  // Announce action completion
  announceAction(action: string, result: string,): void {
    this.statusAnnouncer.textContent = `${action}: ${result}`;
  }
}
```

### Alt Text for Icons

```html
<!-- Icon with alt text -->
<img src="icon.svg" alt="Close" aria-hidden="true">
<span aria-hidden="true">✓</span>
<span class="sr-only">Success</span>

<!-- Decorative icon (hidden from screen readers) -->
<span aria-hidden="true">🎨</span>
```

### Screen Reader Only CSS

```css
/* Visually hidden but available to screen readers */
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

/* Show on focus for keyboard users */
.sr-only-focusable:focus {
  position: static;
  width: auto;
  height: auto;
  padding: inherit;
  margin: inherit;
  overflow: visible;
  clip: auto;
  white-space: normal;
}
```

## Files to Create

- `src/frontend/a11y/screen-reader.ts`
- `src/frontend/a11y/aria-labels.ts`
- `src/frontend/a11y/sr-only.css`

## Implementation Notes (branch p0-a11y-responsive, 2026-11-01)

Landed the core screen-reader navigation slice; four of five open ACs are
closed. What shipped, by AC:

- **Semantic HTML structure** — every main view header now renders its page
  title as a real `<h1 class="title">` (was `<span>`; 18 headers + the chat
  header, `.main-header .title` gained `margin: 0` so layout is unchanged).
  The nested-main bug is gone: `#app-root` dropped `role="main"`, so each
  view's single `<main class="main-content">` is the page's only main
  landmark (`ui.ts` / `focus.ts` fallback selectors already match
  `#app-root`, so focus restoration is unaffected). Landmarks verified:
  `<aside aria-label>` sidebar + `<nav aria-label>` + per-view `<main>` +
  skip link (`#app-root`, first focusable element; hidden only in print).
- **Alt text for images/icons** — all icon-only buttons now carry accessible
  names: hamburgers (`accessibility.toggleSidebar`, all 15 header files,
  replacing three hardcoded English labels), sidebar settings gear,
  message-action buttons (title mirrored into `aria-label`), panel/modal
  close buttons (`common.close` / `common.remove`), branch-merge
  up/down/remove (new `branches.moveUp`/`branches.moveDown` keys),
  notification dismiss/mark-read, chat-list rename/pin/unarchive/delete,
  memory-panel edit/pin/jump, and `aria-label`s on the nine unnamed
  right-panel `<aside>`s (reusing each panel's own heading key). Avatars
  already carried `alt` (`accessibility.userAvatar`).
- **Screen reader announcements for state changes** — the battle panel now
  renders a persistent `aria-live="polite" aria-atomic="true"` `.sr-only`
  announcer (`battle/panel-live.ts`, survives the full re-render wipes and
  only rewrites text when round/turn/status actually change; announces
  "Round N: X's turn" and "Battle ended"). The SSE-driven world conditions
  strip is a polite live region. Toast container, banner and ticker live
  regions pre-existed.
- **Proper heading hierarchy** — partial, intentionally left unchecked: the
  per-page `<h1>` landed, but settings/admin sections still start at `h3`
  under the `h1` (h2 level skipped). Fixing those section levels is the
  remaining polish; deep admin screens are out of this slice's scope.

Also in this slice (keyboard side of navigation): battle `1-9` action slots,
world-page `g i`/`g l`/`g t` focus jumps, and ↑/↓ selection with focus
follow in the inventory item list — see the epic Phase 3/4 notes.

Unit coverage: `battle/panel-live.test.ts` (slot dispatch, announcements,
live-region persistence), `inventory.test.ts` (`moveSelection`). Gates:
`bun run typecheck:frontend`, scoped `eslint`/`dprint`, `lint:css`,
`markuplint`, `bun run i18n:check` (9/9 locales), battle + shortcuts +
inventory + world suites — all green.

## Reconciliation (2027-01-01)

Partly landed — this ticket stays open, re-scoped to the remainder only. Re-verified on the current tree: the persistent `aria-live` battle announcer (`src/frontend/battle/panel-live.ts:23-39`), per-page `<h1>` titles, landmarks, and icon-button accessible names from the Implementation Notes below are present, and every AC above is checked except heading hierarchy.

Remaining scope (only open AC): proper heading hierarchy — settings/admin sections still start at `h3` under the page `h1` (h2 level skipped, per the Implementation Notes); `<h3>` elements remain in shipped views (e.g. `src/views/blog.html`, `src/views/notifications.html`, `src/views/world-detail.html`). Audit each view heading outline, fix skipped levels, and check the box with the owning change.

## Resolution (next-0101f lane A, 2027-01-01)

Partly landed — ticket stays **In Progress**; the heading AC above stays unchecked because its settings half remains (see Deferrals). Headings only: no text, class, attribute, or style changes.

Fixed in this lane, per file (before → after):

- `src/views/age-gate.html:15` — lone `h2` with no `h1` on the page → `h1` (inline style preserved).
- `src/views/notifications.html:72` — `h1` (`:20`) → filters `h3` → `h2`.
- `src/views/world-detail.html:151,232,251` — `h1` (`:14`) → timeline-modal `h3` → `h2`, map-zones `h3` → `h2`, map-group `h4` → `h3`.
- Admin panels composed under the single `h1` in `src/views/admin.html:14` (no intervening `h2`): every top-level tab panel whose first heading was `h3` shifted down one level (`h3`→`h2`, `h4`→`h3`, `h5`→`h4`, open and close tags): `agent-actions-panel.html`, `analytics-panel.html` (plan-named), `asset-review-panel.html`, `character-approvals-panel.html`, `db-backup-panel.html` (plan-named), `harness-queue-panel.html`, `health-panel.html` (plan-named), `local-models-panel.html`, `lora-panel.html`, `mfa-panel.html`, `models-panel.html`, `overview-panel.html`, `resources-panel.html`, `review-panel.html`, `system-panel.html`, `templates-panel.html`, `watchdog-panel.html`, `workflows-panel.html`, `worktree-grants-panel.html` (nested in `users-panel.html:145`, which has no heading of its own). `worlds-panel.html:135` detail-name `h4` → `h3` (panel has no title heading; follows the shifted overview `h2`).

Audited, intentionally unchanged:

- `integration-tokens-panel.html` — nested inside `system-panel.html:702`; its `h3` now follows shifted system `h2` sections, so no level is skipped in the composed outline.
- `honkbox-status-panel.html:7` — nested sibling after `local-models-panel.html` in the same tab (`admin.html:225`); its lone `h4` follows the shifted local-models `h3` subsection headings, so no skip. Semantically it reads as a subsection rather than a sibling section; noted, not re-leveled.
- Panels already starting at `h2` (`agent-tokens`, `character-overrides`, `config-schema`, `sd-templates`) and panels with no headings (`audit`, `builder`, `chats`, `plugins`, `users`, `world-events` — tab buttons carry the section name) have no skip and were left alone.

Deferrals (why the AC stays open):

- Settings half of the AC: `src/components/settings/keys-panel.html:80,119,148` and `notifications-panel.html:10,18` still start at `h3` under the `src/views/settings.html:23` `h1`. Those files were outside this lane's owned set; same one-level shift applies when a lane owns them.
- `src/views/blog.html` outline (`h1` → `h2` → `h3`) already has no skip; untouched.

Verification: before/after `grep '<h[1-6]'` outlines recorded in `.tmp/intercom/FIXED-next-0101f-A-a11y.md`; no CSS/test pins on the changed heading tags were found (`src/public/css` has no bare `h1`–`h6` rules; tests reference headings by id/class/text only); targeted tests 115 pass / 0 fail (age-gate ×2 suites, world-license, admin-models role-hints, focus traps); `markuplint` passes every edited file (the `lint:html` gate's 7 errors are pre-existing in untouched files).

## Resolution addendum (next-0101f lane A2, 2027-01-01)

Closed — the heading-hierarchy AC above is now checked, completing every acceptance criterion. The views/admin half landed in lane A (`f78063a0e`, see the Resolution above); this lane completes the settings half. Headings only: no text, class, attribute, or style changes.

Fixed in this lane, per file (before → after):

- `src/components/settings/keys-panel.html:80,119,148` — `h3` → `h2` (generate-new-key, revoke-key, rotate-key), under the single `h1` in `src/views/settings.html:23`. These were the only headings in the panel; no deeper levels to shift.
- `src/components/settings/notifications-panel.html:10,18` — `h3` → `h2` (notification preferences, muted worlds), same `h1` context; only headings in the panel.

Sweep of every other `src/components/settings/*-panel.html` found no other `<h1>`–`<h6>` headings, so no other panel has a skip under the settings `h1`.

Re-audited, intentionally unchanged:

- `src/components/admin/honkbox-status-panel.html:7` — its lone `h4` is included immediately after `local-models-panel.html` (`src/views/admin.html:225`), whose outline after lane A's shift is `h2` (`:6`) → `h3` subsections (`:13,171,312,431`). The `h4` therefore follows an `h3` with no level skipped in the composed admin outline; it reads as a subsection of the local-models section. Left unchanged (see `.tmp/intercom/FIXED-next-0101f-A2-settings-a11y.md`).

Pin checks before editing: no bare `h2`/`h3` CSS rules target these panels (class-scoped heading rules in `src/public/css` are for unrelated components); no JS selects these headings by tag; no test references `keys-panel.html`, `notifications-panel.html`, or `honkbox-status-panel.html` by filename. Verification details are recorded in the FIXED note cited above.

## Related Tasks

- TASK-keyboard-navigation.md
- TASK-mobile-touch-gestures.md
- TASK-responsive-design.md
