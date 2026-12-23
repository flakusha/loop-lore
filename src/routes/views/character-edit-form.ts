// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 275

/**
 * Character Edit Form — HTML template builder
 *
 * Extracted from characters.ts to stay under size gate.
 * Called by serveCharacterEditForm after loading the actor from DB.
 */

import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { avatarFocusSection, } from "./avatar-focus-section";
import { alternateGreetingsSection, } from "./character-edit-alternate-greetings";
import { INTERNAL_TRAITS_SECTION, PROACTIVE_SECTION, } from "./character-edit-sections";
import { growthSection, } from "./character-growth-section";
import { panelsSection, } from "./character-panels-section";
import { journalKeyphraseSection, } from "./journal-keyphrase-section";
import { escapeHtml, } from "./layout";

/** HTML-attribute escaper for double-quoted attribute values (e.g. `value="..."`).
 * Delegates to the canonical `escapeHtml` (`Bun.escapeHTML` since the adoption):
 * the runtime already encodes `'` (`&#x27;`), so the old local `&#39;` append is
 * gone — same decoded value, one escape table.
 *
 * NOT sufficient for single-quoted JS string bodies inside Alpine `x-data` /
 * `x-on` or inline `<script>` (entities decode before the JS runs, so `&#x27;`
 * becomes a live quote): those slots need `escapeHtmlAndJsString`
 * (see `./escape-html`). Current characterId inputs are server-generated UUIDs,
 * so the dual-context call sites below are not attacker-reachable; switch them
 * to the dual escaper if ids ever become user-settable.
 * @param str - raw string
 * @returns attribute-escaped string */
function escapeAttr(str: string,): string {
  return escapeHtml(str,);
}

const CHARACTER_COMPONENTS_DIR = join(import.meta.dir, "..", "..", "components", "character",);
const panelBodyCache = new Map<string, string>();

/** Load a character panel template inner body. The outer mount tag (which
 *  carries its own `x-data`) is stripped — the caller provides the `x-data`
 *  wrapper. Results cached per process.
 * @param file - panel template filename
 * @returns the stripped panel body HTML
 */
function loadPanelBody(file: string,): string {
  const cached = panelBodyCache.get(file,);
  if (cached !== undefined) { return cached; }
  const raw = readFileSync(join(CHARACTER_COMPONENTS_DIR, file,), "utf8",);
  // Drop license + mount-doc comments, then the outer mount tag (which
  // carries its own `x-data` — the caller provides the wrapper instead).
  const body = raw
    .replace(/<!--[\s\S]*?-->/g, "",)
    .replace(/^[\s\S]*?<(?:section|div)[^>]*>/, "",)
    .replace(/<\/(?:section|div)>\s*$/, "",)
    .trim();

  panelBodyCache.set(file, body,);
  return body;
}

/**
 * Collapsible Rich Extension Fields section. Drives the
 * `characterExtensionEditorFactory` Alpine plugin and serializes the
 * canonical draft to a single `PUT /api/actors/:actorId` round-trip.
 * Bundle requirements travel in via the factory's second argument; the
 * server-side renderer doesn't statically know which bundle a character
 * opts into, so the factory starts with `undefined` requirements and
 * the FE lazy-binds via `setBundleRequirements(...)` after the load.
 *
 * @param characterId - actor id interpolated into the panel wrapper
 * @param loadBody - panel template loader (filename → inner body HTML)
 * @param escapeAttr - attribute escaper for the actor id
 * @returns the rich-extension-editor section HTML
 */
export function extensionEditorSection(
  characterId: string,
  loadBody: (file: string,) => string,
  escapeAttrFn: (str: string,) => string,
): string {
  return `        <details class="form-section" data-testid="character-extension-editor-section" open style="margin-top:var(--space-6);border:1px solid var(--border-default);border-radius:var(--radius-md);padding:var(--space-4)">
          <summary style="cursor:pointer;font-weight:600;font-size:var(--text-lg)">Rich Extension Fields</summary>
          <p class="form-hint" style="color:var(--text-secondary);margin:var(--space-2) 0 var(--space-4)">Bundle-driven fields: ability scores, inventory, vitals, equipment, motivations, relationships, appearance details, and more. Saved to the character's <code>settings</code> blob via PUT.</p>
          <div x-data="characterExtensionEditorFactory('${escapeAttrFn(characterId,)}', undefined,)">
            <section>${loadBody("extension-editor-panel.html",)}</section>
          </div>
        </details>`;
}

/** Input values for the edit form */
export interface EditFormValues {
  name: string;
  desc: string;
  systemPrompt: string;
  personality: string;
  appearance: string;
  defaultOutfit: string;
  welcome: string;
  alternateGreetings: string[];
  scenario: string;
  mesExample: string;
  postHistory: string;
  avatarHtml: string;
  avatarId: string;
  avatarRemoveBtn: string;
  characterId: string;
  /** Avatar crop focus percentages (0-100); applied to `object-position` (TASK-001). */
  avatarFocusX: number;
  avatarFocusY: number;
  /** Optimistic-concurrency version captured when the form loaded (CHAR-1). */
  contentVersion: number;
  /** Author growth toggle (epic-character-growth D1); dynamic (default) or static. */
  growthMode: string;
  /** Opt-in LLM-assist pass (D6); off by default. */
  llmAssistEnabled: boolean;
  /** Current arc stage (character_arc.current_stage); introduction when none. */
  arcStage: string;
  /** Arc stage description (character_arc.stage_description); "" when none. */
  arcDescription: string;
  /** Recent applied growth entries, newest first (epic-character-growth); empty when none. */
  recentEntries: Array<{ axis: string; reason: string; recordedAt: string }>;
  /** Attached rig manifest asset id (kirie rig-manifest/v1), or empty. */
  rigManifestAssetId: string;
  /** Display name for attached rig manifest, or empty. */
  rigManifestName: string;
  /** Attached rig status for initial render (defaults to missing/ok by presence). */
  rigStatus?: "ok" | "missing" | "invalid";
  /** Human-readable invalid-rig reason for initial render. */
  rigError?: string;
  /** 5-tier NSFW content rating (sfw | nsfw_mild | nsfw_moderate | nsfw_intense | nsfw_extreme). */
  contentRating: string;
  /** Natural-language voice direction stored in actors.settings. */
  voiceDescription: string;
  /** Linked voice-sample audio asset (empty when unset). */
  voiceSampleAssetId: string;
  voiceSampleMimeType: string | null;
  voiceSampleFilename: string | null;
  /** Per-actor autorouting pin from actors.settings (blank = no actor pin). */
  actorPinProvider: string;
  actorPinModel: string;
}

/**
 * Called by serveCharacterEditForm after DB lookup.
 *
 * When `cspNonce` is supplied, the inline `<script>` block at the foot of
 * the form carries the nonce so it executes under the strict CSP (no
 * `'unsafe-inline'`). When omitted, the script emits without a nonce —
 * acceptable in tests / non-CSP contexts.
 * @param v - edit form values
 * @param options
 * @param options.cspNonce
 * @returns the edit form HTML
 */
export function buildEditFormHtml(v: EditFormValues, options: { cspNonce?: string } = {},): string {
  const nonceAttr = options.cspNonce ? ` nonce="${options.cspNonce}"` : "";
  return `<div style="max-width:720px;margin:0 auto;width:100%">
      <form id="char-edit-form" data-testid="character-edit-form">
        <input type="hidden" id="char-avatar-id" value="${escapeAttr(v.avatarId,)}" />
        <input type="hidden" id="char-data-version" value="${v.contentVersion}" />
        <div class="form-group" style="display:flex;align-items:flex-start;gap:var(--space-4);flex-wrap:wrap">
          <div style="width:clamp(180px, 36vw, 320px);max-width:100%;aspect-ratio:1;border-radius:var(--radius-md);background:var(--bg-tertiary);display:flex;align-items:center;justify-content:center;font-size:96px;flex-shrink:0;overflow:hidden;border:1px solid var(--border-default)">
            <div id="avatar-preview" style="width:100%;height:100%">${v.avatarHtml}</div>
          </div>
          <div style="display:flex;flex-direction:column;gap:var(--space-2)">
            <label class="btn btn-secondary" style="cursor:pointer">
              <span id="upload-avatar-label">Upload Avatar</span>
              <input type="file" accept="image/*" style="display:none" id="avatar-input" x-on:change="window.uploadAvatar($event.target)" data-testid="avatar-input" />
            </label>
            <button type="button" class="btn btn-secondary" x-on:click="window.pickCharacterAvatar()" data-testid="avatar-pick-gallery">Choose from gallery</button>
            ${v.avatarRemoveBtn}
          </div>
        </div>
${avatarFocusSection(v,)}
        <div class="form-group" id="char-rig-section" data-rig-actor-id="${
    escapeAttr(v.characterId,)
  }" data-rig-manifest-asset-id="${escapeAttr(v.rigManifestAssetId,)}" data-rig-status="${
    escapeAttr(v.rigStatus ?? (v.rigManifestAssetId ? "ok" : "missing"),)
  }" style="border:1px solid var(--border-default);border-radius:var(--radius-md);padding:var(--space-3);margin-bottom:var(--space-4)">
          <label class="form-label">Rig (experimental)</label>
          <p class="form-hint" id="char-rig-status">${
    v.rigStatus === "invalid"
      ? `Rig manifest invalid: ${escapeHtml(v.rigError || "Unknown error",)}${
        v.rigManifestAssetId ? ` (${escapeHtml(v.rigManifestAssetId,)})` : ""
      }`
      : `Manifest: ${
        v.rigManifestAssetId
          ? `${escapeHtml(v.rigManifestName || v.rigManifestAssetId,)} (${escapeHtml(v.rigManifestAssetId,)})`
          : "None"
      }`
  }</p>
          <div style="display:flex;gap:var(--space-2);flex-wrap:wrap;margin-top:var(--space-2)">
            <button type="button" class="btn btn-secondary btn-sm" data-testid="rig-attach-btn" x-on:click="window.attachRigManifest('${
    escapeAttr(v.characterId,)
  }')">Attach manifest</button>
            <button type="button" class="btn btn-ghost btn-sm" data-testid="rig-detach-btn" x-on:click="window.detachRigManifest('${
    escapeAttr(v.characterId,)
  }')">Detach</button>
            <button type="button" class="btn btn-ghost btn-sm" data-testid="rig-preview-btn" data-rig-action="needs-rig" x-on:click="window.previewRigManifest('${
    escapeAttr(v.characterId,)
  }')"${Boolean(v.rigManifestAssetId,) && v.rigStatus !== "invalid" ? "" : " disabled"}>Preview</button>
            <button type="button" class="btn btn-ghost btn-sm" data-testid="rig-download-btn" data-rig-action="needs-rig" x-on:click="window.downloadRigPng('${
    escapeAttr(v.characterId,)
  }')"${Boolean(v.rigManifestAssetId,) && v.rigStatus !== "invalid" ? "" : " disabled"}>Download PNG</button>
            <button type="button" class="btn btn-ghost btn-sm" data-testid="rig-use-avatar-btn" data-rig-action="needs-rig" x-on:click="window.useRigAsAvatar('${
    escapeAttr(v.characterId,)
  }')"${
    Boolean(v.rigManifestAssetId,) && v.rigStatus !== "invalid" ? "" : " disabled"
  }>Use composed image as avatar</button>
          </div>
          <div style="display:flex;gap:var(--space-2);flex-wrap:wrap;align-items:center;margin-top:var(--space-2)">
            <label class="form-label" for="char-rig-emotion" style="margin:0">Emotion</label>
            <select class="form-input" id="char-rig-emotion" data-testid="rig-emotion-select" style="width:auto;min-width:10rem">
              <option value="neutral">neutral</option>
              <option value="happy">happy</option>
              <option value="sad">sad</option>
              <option value="angry">angry</option>
              <option value="surprised">surprised</option>
              <option value="fearful">fearful</option>
              <option value="disgusted">disgusted</option>
              <option value="excited">excited</option>
              <option value="calm">calm</option>
              <option value="embarrassed">embarrassed</option>
              <option value="confused">confused</option>
              <option value="tired">tired</option>
              <option value="smug">smug</option>
              <option value="love">love</option>
              <option value="playful">playful</option>
            </select>
            <button type="button" class="btn btn-ghost btn-sm" data-testid="rig-save-emotion-btn" data-rig-action="needs-rig" x-on:click="window.saveRigAsEmotionAvatar('${
    escapeAttr(v.characterId,)
  }')"${Boolean(v.rigManifestAssetId,) && v.rigStatus !== "invalid" ? "" : " disabled"}>Save as emotion avatar</button>
          </div>
          <canvas id="char-rig-preview" width="256" height="256" style="display:none;margin-top:var(--space-3);max-width:256px;width:100%;border:1px solid var(--border-default);border-radius:var(--radius-sm);background:var(--bg-tertiary)"></canvas>
        </div>
        <div class="form-group"><label class="form-label" for="edit-voice-desc">Voice Description</label><textarea class="form-input form-textarea" id="edit-voice-desc" rows="2" maxlength="2000" placeholder="Natural-language voice direction, e.g. calm low-pitched narrator">${
    escapeHtml(v.voiceDescription,)
  }</textarea></div>
        <div class="form-group"><label class="form-label" for="voice-input">Voice Sample</label>
          <input type="hidden" id="char-voice-id" value="${escapeAttr(v.voiceSampleAssetId,)}" />
          <input type="hidden" id="char-voice-remove" value="" />
          <label class="btn btn-secondary" style="cursor:pointer"><span>Upload Voice Sample</span>
            <input type="file" accept="audio/*" style="display:none" id="voice-input" x-on:change="window.uploadVoiceSample($event.target)" />
          </label>
          <button type="button" class="btn btn-ghost btn-sm" x-on:click="window.clearVoiceSample()">Remove</button>
          ${
    v.voiceSampleAssetId
      ? `<p class="form-hint">Current sample: ${escapeHtml(v.voiceSampleFilename ?? v.voiceSampleAssetId,)} (${
        escapeHtml(v.voiceSampleMimeType ?? "audio",)
      }). Uploading another audio file replaces it.</p>`
      : ""
  }
        </div>
        <div class="form-group"><label class="form-label" for="edit-actor-pin-provider">{{{t("actor.pin.provider")}}}Pinned Provider</label><input class="form-input" type="text" id="edit-actor-pin-provider" data-testid="edit-actor-pin-provider" placeholder="Auto" x-on:input="window.onActorPinProviderInput()" value="${
    escapeHtml(v.actorPinProvider,)
  }" /></div>
        <div class="form-group"><label class="form-label" for="edit-actor-pin-model">{{{t("actor.pin.model")}}}Pinned Model</label><input class="form-input" type="text" id="edit-actor-pin-model" data-testid="edit-actor-pin-model" placeholder="Auto" value="${
    escapeHtml(v.actorPinModel,)
  }" /><p class="form-hint" style="color:var(--text-secondary)">{{{t("actor.pin.hint")}}}Leave both blank for Auto routing; falls through to the chat pin when set.</p></div>
        <div class="form-group" id="edit-actor-pin-tos-warning" style="display:none"><small id="edit-actor-pin-tos-notice" role="note" data-testid="edit-actor-pin-tos-notice" style="display:block;margin-bottom:var(--space-1)">ⓘ {{{t("chat.pin.tosNotice")}}}Notice: this provider may use a subscription/coding plan whose terms can block use from custom clients or harnesses.</small><small id="edit-actor-pin-tos-warning-text" style="color:var(--warning);display:block;margin-bottom:var(--space-1)">{{{t("chat.pin.tosWarning")}}}Warning: this provider is coding-plan-restricted for non-programming surfaces under its plan terms of service.</small><label style="display:flex;gap:var(--space-2);align-items:start"><input type="checkbox" id="edit-actor-pin-tos-ack" data-testid="edit-actor-pin-tos-ack" x-on:change="window.onActorPinTosAckChange($event.target)" /><span>{{{t("chat.pin.tosAck")}}}I understand this provider is plan-restricted for non-chat use and want to save the pin anyway.</span></label></div>
        <a class="btn btn-ghost btn-sm open-in-editor" data-editor-path="src/routes/views/character-edit-form.ts" data-editor-line="152" href="#" hidden>Open in $EDITOR</a>
        <div class="form-group"><label class="form-label" for="edit-name">Display Name</label><input class="form-input" type="text" id="edit-name" value="${
    escapeHtml(v.name,)
  }" /></div>
        <div class="form-group"><label class="form-label" for="edit-desc">Description</label><textarea class="form-input form-textarea" id="edit-desc" rows="3">${
    escapeHtml(v.desc,)
  }</textarea></div>
        <div class="form-group"><label class="form-label" for="edit-system">System Prompt</label><textarea class="form-input form-textarea" id="edit-system" rows="6">${
    escapeHtml(v.systemPrompt,)
  }</textarea></div>
        <div class="form-group"><label class="form-label" for="edit-personality">Personality</label><textarea class="form-input form-textarea" id="edit-personality" rows="4">${
    escapeHtml(v.personality,)
  }</textarea></div>
        <div class="form-group"><label class="form-label" for="edit-appearance">Appearance</label><textarea class="form-input form-textarea" id="edit-appearance" rows="3">${
    escapeHtml(v.appearance,)
  }</textarea></div>
        <div class="form-group"><label class="form-label" for="edit-outfit">Default Outfit</label><input class="form-input" type="text" id="edit-outfit" value="${
    escapeHtml(v.defaultOutfit,)
  }" /></div>
        <div class="form-group"><label class="form-label" for="edit-greeting">Welcome Message</label><textarea class="form-input form-textarea" id="edit-greeting" rows="4">${
    escapeHtml(v.welcome,)
  }</textarea></div>
${alternateGreetingsSection(v.alternateGreetings, nonceAttr,)}
        <div class="form-group"><label class="form-label" for="edit-scenario">Scenario</label><textarea class="form-input form-textarea" id="edit-scenario" rows="3">${
    escapeHtml(v.scenario,)
  }</textarea></div>
        <div class="form-group"><label class="form-label" for="edit-example">Example Messages</label><textarea class="form-input form-textarea" id="edit-example" rows="5">${
    escapeHtml(v.mesExample,)
  }</textarea></div>
        <div class="form-group"><label class="form-label" for="edit-post-history">Post-History Instructions</label><textarea class="form-input form-textarea" id="edit-post-history" rows="4">${
    escapeHtml(v.postHistory,)
  }</textarea></div>
        <div class="form-group"><label class="form-label" for="edit-content-rating">Content Rating</label><select class="form-input" id="edit-content-rating">
          <option value="sfw"${v.contentRating === "sfw" ? " selected" : ""}>SFW — Safe</option>
          <option value="nsfw_mild"${v.contentRating === "nsfw_mild" ? " selected" : ""}>Mild</option>
          <option value="nsfw_moderate"${v.contentRating === "nsfw_moderate" ? " selected" : ""}>Moderate</option>
          <option value="nsfw_intense"${v.contentRating === "nsfw_intense" ? " selected" : ""}>Intense</option>
          <option value="nsfw_extreme"${v.contentRating === "nsfw_extreme" ? " selected" : ""}>Extreme</option>
        </select>
        <p class="form-hint" style="color:var(--text-secondary)">Maximum explicit content this character may produce. Gated by your account&rsquo;s NSFW preference.</p></div>
${extensionEditorSection(v.characterId, loadPanelBody, escapeAttr,)}
${INTERNAL_TRAITS_SECTION}
${
    growthSection(
      {
        characterId: v.characterId,
        growthMode: v.growthMode,
        llmAssistEnabled: v.llmAssistEnabled,
        arcStage: v.arcStage,
        arcDescription: v.arcDescription,
        contentVersion: v.contentVersion,
        recentEntries: v.recentEntries,
      },
      escapeAttr,
    )
  }
${PROACTIVE_SECTION}
${journalKeyphraseSection(v.characterId, escapeAttr, nonceAttr,)}
${panelsSection(v.characterId, loadPanelBody, escapeAttr,)}
        <div style="display:flex;gap:var(--space-3);justify-content:flex-end;margin-top:var(--space-6)">
          <a href="/views/characters" class="btn btn-secondary" data-testid="cancel-edit-character">Cancel</a>
          <button type="button" class="btn btn-primary" x-on:click="window.saveCharacterEdit('${
    escapeAttr(v.characterId,)
  }')" data-testid="save-character-btn">Save Character</button>
      </form>
      <script${nonceAttr}>
        (async () => {
          if (typeof globalThis.updateAvatarFocusPreview === 'function') { globalThis.updateAvatarFocusPreview(); }
          if (typeof globalThis.initActorPinTosWarning === "function") { globalThis.initActorPinTosWarning(); }
          if (typeof globalThis.loadInternalTraits === 'function') { await globalThis.loadInternalTraits('${
    escapeAttr(v.characterId,)
  }'); }
          if (typeof globalThis.loadProactiveConfig === 'function') { await globalThis.loadProactiveConfig('${
    escapeAttr(v.characterId,)
  }'); }
          if (typeof globalThis.refreshRigStatus === 'function') { await globalThis.refreshRigStatus('${
    escapeAttr(v.characterId,)
  }'); }
        })();
      </script>
    </div>`;
}
