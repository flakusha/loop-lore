<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# NSFW Content & Mechanics Specification

> **Status:** Partially implemented — capability/gating layer shipped (epic In Review); game-mechanics coupling and the safety-research notes are design-only. Authoritative source: `src/`.

## Implemented

- 5-tier content rating + enforcement contract — `src/schemas/nsfw-rating.ts` (supersedes this spec's older 3-level safe/mature/adult model).
- Consent tracking — `src/schemas/consent.ts`; consent ledger `nsfw_consent_state` (migration 069); per-chat/user/world overrides — `src/nsfw/moderation-service/` + `src/routes/nsfw-moderation/`; age-gate weakest-link across participants — `src/middleware/nsfw-gate/consent.ts`; generation-boundary gating — `src/generation/auto-gen/`.
- Capability gate, PII redaction, runtime config, seduction prerequisites, social integration, telemetry id-hashing — `src/nsfw/` (+ `injection/`).

## Not implemented / aspirational

- Per-mechanic opt-in/out matrix (intimacy, seduction, body, pregnancy, fantasy = opt-out; combat, reputation = opt-in) with per-chat overrides and a user `nsfwLevel` ceiling.
- Relationship-graph coupling (intimacy gating, NSFW events as relationship deltas) — depends on the unimplemented relationships design.
- NSFW ↔ combat / social / faction / quest interactions (reputation consequences, faction taboos, gated quests and rewards).
- §5 research notes (future-facing, not behavior): verification escalation, consent lifecycle states, filter levels + hard/soft limits, emergency stop, memory redaction + TTL hygiene, metadata-only moderation, watermarked auto-expiring exports.

## Epics

- `.plan/epics/epic-nsfw-capabilities.md` — capability layer (ratings, consent, gating).
- `.plan/epics/epic-nsfw-moderation-priority.md` — post-generation enforcement/audit; `.plan/epics/epic-nsfw-game-mechanics.md` — mechanics coupling; `docs/frontend/age-gate.md` — age-gate UI.

## Operational policy (decided 2026-12-18)

- **Fail-open policy.** Infrastructure errors (database unavailable, missing user preferences, unreadable gate config) fail open and the request is tagged `verdict_unavailable`; a content verdict (classifier or policy says the content is NSFW/blocked) always fails closed. There is no config knob to change either direction.
- **Age gate default.** `ageGate.enabled` stays `false` by default: the NSFW gate is opt-in per deployment and the verdict is documented rather than flipped silently. `ageGate.minimumAge` is the single age threshold; `nsfw.nsfwMinAge` is deprecated and ignored (kept only so old config files parse). Registration collects no birth date because the gate is off by default; revisit only if it becomes default-on.
- **Memory rating isolation.** Memories are stamped at extraction with the source chat's NSFW enabled state and rating (stored in the existing `actor_memories.context` JSON). Injection rejects memories formed in an NSFW chat when the target chat is SFW, and memories whose source rating exceeds the target ceiling (the viewing actor's rating). Legacy unstamped memories stay injectable.
- **Media generation routes.** Image and video generation call the NSFW capability/age gate (`canAccessNsfw`) and answer 403 when the principal is not allowed. Upload-time moderation of imported assets is not wired yet: the moderation service (`src/nsfw/moderation-service/`) is the intended target, while an uploader-declared rating tag already flags assets at read time.
- **Web config.** `nsfw.defaultNsfwScope`, `nsfw.consentRequired`, `nsfw.useLlmClassifier` and `nsfw.auditLogging` are file/config-only (no admin web editor); `nsfw.allowNsfw` is the only runtime-editable NSFW key.
- **User rating preference.** A user may pick `maxRating` above their actors' rating; the actor rating still caps what is shown, and the settings hint says so.
