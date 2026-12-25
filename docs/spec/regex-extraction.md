<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Regex Extraction Pipeline

**Status:** WIP
**Type:** Feature Spec
**Dependencies:** assistant-commands.md, memory-system.md

---

## Overview

`src/regex/` is a centralized, domain-organized library of compiled regular
expressions plus small extractor/parser helpers used across the codebase. The
central `index.ts` re-exports the compiled patterns from each submodule so
callers can import from `regex` directly or from the specific submodule.

Every submodule ships alongside a `*.test.ts`, giving the pipeline broad test
coverage. Patterns are compiled once at module load and exported as constants.

## 1. Module Map

| Submodule | Exports (selected) | Domain |
| --------- | ------------------ | ------ |
| `image-edit.ts` | `COMMAND_PATTERNS`, `TAG_BACKGROUND`, `TAG_FACE`, `TAG_OBJECT` | Image-edit command tags |
| `intent.ts` | `AssistantIntent`, `INTENT_PATTERNS`, `REGEX_SPECIAL_CHARS`, `SLASH_COMMAND` | Assistant intent detection |
| `memory-classification.ts` | `ENTITY_PATTERN`, `EPISODIC_ACTION`, `EPISODIC_TEMPORAL`, `IMPORTANCE_DECISION`, `IMPORTANCE_EMOTION`, `KEYWORD_ACTION_VERBS`, `KEYWORD_PROPER_NOUN`, `PROCEDURAL_LEARNING`, `PROCEDURAL_PREFERENCE` | Memory signal extraction |
| `transitions.ts` | `MOVEMENT_VERBS`, `SCENE_CHANGE`, `TRANSITION_PHRASES`, `TEMPORAL_TRANSITION`, `CONTEXT_CUT` | Narrative transition detection |
| `hallucination.ts` | `ITEM_INDICATORS`, `LOCATION_INDICATORS`, `WORLD_INDICATORS` | Hallucination guardrails |
| `music-urls.ts` | `EXTERNAL_MUSIC_PATTERNS` | External music URL detection |
| `html-sanitize.ts` | `HASH_INJECTION_LINK`, `HASH_INJECTION_SCRIPT`, `ON_EVENT_DOUBLE`, `ON_EVENT_SINGLE`, `ON_EVENT_UNQUOTED`, `DANGEROUS_TAGS`, `sanitizeHtml`, `sanitizeFinalHtml`, `createStreamingSanitizer`, `stripScriptTags`, `stripUnsafeUrlAttributes` | Asset hash injection + sanitization |
| `story-events.ts` | `COMBAT_*`, `ITEM_*`, `LOCATION_*`, `LORE_*`, `NPC_*`, `TIME_*` | Story-event extraction |
| `template.ts` | `HTML_EXTENSION`, `I18N_DIRECTIVE`, `ICON_DIRECTIVE`, `INCLUDE_DIRECTIVE`, `TITLE_TAG` | Template directives |
| `narrative.ts` | `ACTION_MARKER`, `DIALOGUE_QUOTES`, `FIRST_PERSON`, `PAST_VERBS`, `PRESENT_VERBS`, `PROPER_NOUN`, `PROPER_NOUN_ENTITY`, `SENTENCE_END` | Narrative-quality signals |
| `cookies.ts` | `CSRF_TOKEN`, `LL_LOCALE`, `LL_TOKEN` | Cookie parsing |
| `slugs.ts` | `FILENAME_SAFE`, `SLUG_SAFE`, `STRIP_HTML_TAGS`, `STRIP_QUOTES`, `HASHED_ASSET`, … | Slugification / sanitization |
| `commit.ts` | `CONVENTIONAL_COMMIT`, `RELEASE_BRANCH`, `SEMVER` | Commit / semver parsing |
| `dice.ts` | `DICE_SIMPLE`, `DICE_EXTENDED`, `DICE_ROLL_EXTRACT` | Dice notation |
| `code-fence.ts` | `CODE_FENCE_JSON`, `FENCE_OPEN`, `JSON_ARRAY` | Code-fence / JSON extraction |
| `placeholders.ts` | `DOUBLE_BRACE`, `SINGLE_BRACE`, `MENTION`, `MENTION_AT_END`, `OBJECT_TYPE`, `WORKFLOW_TAG` | Placeholder / i18n directives |
| `telemetry.ts` | `recordRegexCall`, `getRegexTelemetrySnapshot`, `resetRegexTelemetry`, `setRegexTelemetryEnabled` | Opt-in per-pattern match counters |
| `telemetry-flush.ts` | `flushRegexTelemetry` | Counter → telemetry-sink flush |

## 2. Story-Event Detail

`story-events.ts` is the largest consumer grouping. Its exported patterns cover:

- **Combat:** `COMBAT_ACTION`, `COMBAT_DAMAGE`, `COMBAT_PATTERNS`.
- **Items:** `ITEM_GIVE`, `ITEM_TAKE`, `ITEM_DROP`, `ITEM_PATTERNS`.
- **Locations:** `LOCATION_MOVEMENT`, `LOCATION_TRAVEL`, `LOCATION_PATTERNS`.
- **Lore:** `LORE_REVELATION`, `LORE_ANCIENT`, `LORE_PATTERNS`.
- **NPCs:** `NPC_DISPOSITION`, `NPC_STATE`, `NPC_REVELATION`, `NPC_PATTERNS`.
- **Time:** `TIME_CELESTIAL`, `TIME_HOURS`, `TIME_NEXT_PERIOD`, `TIME_PATTERNS`.

## 3. Usage

```typescript
import { INTENT_PATTERNS, SLUG_SAFE } from "regex";
// or
import { INTENT_PATTERNS } from "regex/intent";
```

Import the compiled constant from `regex` (central) or the specific submodule.
Submodules may additionally export parser/extractor functions; consult the
submodule source for those beyond the pattern constants listed above.

## 4. Current State

- Active and broadly used: patterns feed assistant intent detection, memory
  classification, story-event extraction, asset hash injection, and template
  rendering.
- The library is pattern/extractor-only — it does not own higher-level
  pipeline orchestration (that lives in the calling services).

## 5. Usage Notes — Regex Precision Telemetry

Opt-in per-pattern match counters (calls vs matches) surface regex
false-positive/precision regressions in telemetry. **Off by default** — the
counter hook early-returns when disabled, so there is zero per-call cost
unless explicitly enabled.

Enable with `TELEMETRY_REGEX_PRECISION=1` **and** the events sink on
(`TELEMETRY_EVENTS_ENABLED=1` or `TELEMETRY_ENABLED=1`); with the sink off
there is nowhere to flush, so the flag resolves to off. While enabled,
counters accumulate per stable pattern label and flush every 60s to the
telemetry sink as one `regex.precision` event per pattern:

```json
{
  "eventType": "regex.precision",
  "source": "server",
  "data": { "pattern": "intent:generate:character", "calls": 12, "matches": 9 }
}
```

No PII is logged — pattern labels and aggregate counts only. Message
content, targets, and match text never leave the process.

Instrumented production match sites:

- `action-parser.ts` — verb patterns (`action-parser:verb:<verb>`) and
  target extraction (`action-parser:target`).
- `workflow-routing.ts` — `INTENT_PATTERNS` (`intent:<intent>:<target>`).

`memory-classification.ts` patterns have **no production consumer** (only
re-exported via `regex/index.ts` and exercised by tests), so they are
deliberately not instrumented.

## 6. HTML Sanitizer Pipeline

`html-sanitize.ts` (patterns and pipeline in `html-sanitize-core.ts`, streaming
in `html-sanitize-streaming.ts`) is the single source of truth for the SSE
bubble payload:

- **Core pipeline** (`sanitizeHtml`): strips `<script>` spans (linear scan, no
  backtracking), inline event handlers in all three quoting styles, dangerous
  tags (paired and void), and `href`/`src`/`base` URL values that normalize to a
  script-executing scheme. URL values are normalized the way the browser URL
  parser sees them (numeric/named character references decoded, tab/CR/LF and
  leading/trailing C0 controls removed, lower-cased); namespaced attributes
  (`xlink:href`, `xml:base`) are checked with the same rules. The pass repeats
  to a fixpoint because removing one fragment can reassemble another
  (`<scr<style>ipt>`); the budget is derived from the input length and an
  exhausted budget fails closed.
- **Streaming hold** (`createStreamingSanitizer`): each call receives the FULL
  accumulated HTML and returns the safe cumulative prefix. It holds from the
  leftmost unclosed paired dangerous tag, and from an unterminated tag whose
  pending URL-bearing or event-handler attribute could still grow into a
  dangerous value. Quotes inside comments (`-->`) and inside CDATA,
  processing instructions or declarations (bogus comments ending at `>` in
  HTML) are content, not attribute delimiters. A quoted URL value is released
  early once its normalized prefix can no longer become a script URL; a
  trailing incomplete character reference always keeps it held. An unquoted
  URL value is always held for a different reason: an unquoted value ends at
  the first `>`, and the wrapper after the content supplies one (`</div>`),
  so a released prefix would be completed into a live tag on the same render.
  A provably-safe URL does not make that harmless - `<base href=...>` changes
  the document base URL and `<link rel=stylesheet href=...>` loads a
  stylesheet for any URL - and the scanner tracks attributes, not tag names.
  The held region also renders as nothing, so releasing it has no visible
  benefit. An unterminated `base`, `link` or `meta` tag is held for the same
  reason: `DANGEROUS_TAGS` only strips it once it has a `>`, and the wrapper
  would supply one - completing a live meta refresh (`http-equiv=refresh`), a
  base-URL retarget or a stylesheet link. A parser-oracle test pins that
  completion.
- **Final flush** (`sanitizeFinalHtml`): the core pipeline plus a cut at an
  unterminated URL-bearing/event-handler tag. The stream is over, so the
  incomplete construct is dropped rather than held - embedding it in the bubble
  wrapper could otherwise let wrapper quotes or `>` terminate the tag and
  produce a live attribute. Even a provably-safe quoted URL prefix is dropped:
  it stays open, and the wrapper after the content contains both a quote (the
  final actions markup) and a `>`, so the tag would complete into a live
  attribute - e.g. an anchor wrapping the actions button with a
  model-controlled `href`. The dropped region is an attribute-value fragment
  inside an unterminated tag, so it never rendered as text and dropping loses
  no visible content.
