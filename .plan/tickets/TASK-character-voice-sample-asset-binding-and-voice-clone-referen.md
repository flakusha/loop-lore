<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Character voice-sample asset binding and voice-clone reference clip

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-tts-foundation

**Summary:** Bind an audio sample asset to a character and expose it to the existing `voice-clone` audio provider path.

**Context:** Character create accepted no voice field (`src/routes/characters/create.ts:48-63`); there was no voice column or link label while `voice-clone` already existed as an audio subtype with a provider map (`src/generation/audio-prompt-profiles.ts:38,108-111`) and link labels are free text (`src/routes/characters/links.ts:31`). The text profile (`TASK-CHARACTER-VOICE-PROFILE`) and provider binding (`TASK-PER-CHARACTER-VOICE-BINDING-FOR-TTS-PROVIDERS-ELEVENLABS-SHA`) cover different halves. Implementation landed in the `promotion-1204` worktree using `settings.voiceDescription` plus an asset-link label `voice` — zero migration, reusing ACL/serving.

**Acceptance Criteria:**

- [ ] Sample upload links to the character with the chosen storage shape (asset link label `voice`).
- [ ] Create/edit UI exposes the description and sample upload.
- [ ] Voice-clone provider path can consume the binding (`readVoiceBinding()` or the actor GET `voice` payload); this consumer seam is still open in `src/generation/**`.

**Caveats:** Authorization (owner/shared/public checks on the referenced asset); stale state (uploading a new sample replaces the old link); partial failure (asset upload and character update are separate requests); no explicit remove control yet.
