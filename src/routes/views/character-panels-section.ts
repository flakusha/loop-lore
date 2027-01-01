// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Collapsible actor sub-resource panels (licensing, notes/items/lore,
 * systems, traits, emotion avatars).
 *
 * Each wrapper binds its own Alpine factory; the outer x-data provides
 * actorId. Panel bodies are inlined from `src/components/character/`
 * (single source of truth — the same files served at
 * `/partials/character/*`). Rendered in the character edit form just
 * before the action footer.
 * @param characterId - actor id interpolated into the panel wrapper
 * @param loadBody - panel template loader (filename to inner body HTML)
 * @param escapeAttr - attribute escaper for the actor id
 * @returns the panels section HTML
 */
export function panelsSection(
  characterId: string,
  loadBody: (file: string,) => string,
  escapeAttr: (str: string,) => string,
): string {
  return `        <details class="form-section" data-testid="actor-panels-section" style="margin-top:var(--space-4);border:1px solid var(--border-default);border-radius:var(--radius-md);padding:var(--space-4)">
          <summary style="cursor:pointer;font-weight:600;font-size:var(--text-lg)">Sub-resources</summary>
          <p class="form-hint" style="color:var(--text-secondary);margin:var(--space-2) 0 var(--space-4)">Licensing, notes / items / lore entries, systems export, permanent traits, and emotion avatar batch jobs.</p>
          <div x-data="{ actorId: '${escapeAttr(characterId,)}' }">
            <section x-data="actorLicensingFactory(actorId)" data-testid="character-licensing">${
    loadBody("licensing-panel.html",)
  }</section>
            <section x-data="actorAvailabilityFactory(actorId)" data-testid="character-availability" style="margin-top:var(--space-4)">${
    loadBody("availability-panel.html",)
  }</section>
            <section x-data="actorSourceUpdateFactory(actorId)" data-testid="character-source-update" style="margin-top:var(--space-4)">
              <h4 class="licensing-title" x-text="t('characters.sourceUpdateTitle')"></h4>
              <button type="button" class="btn btn-secondary btn-sm" @click="check()" :disabled="checking" x-text="checking ? t('characters.sourceUpdateChecking') : t('characters.sourceUpdateCheckButton')"></button>
              <p x-show="status === 'update_available'" x-text="t('characters.sourceUpdateUpdateAvailable')"></p>
              <p x-show="status === 'current'" x-text="t('characters.sourceUpdateCurrent')"></p>
              <p x-show="status === 'unknown'" x-text="t('characters.sourceUpdateUnknown')"></p>
              <p class="licensing-error" x-show="error" x-text="error"></p>
              <ul x-show="diff.length > 0">
                <template x-for="item in diff" :key="item.field">
                  <li>
                    <label>
                      <input type="checkbox" :checked="isSelected(item.field)" @change="toggleField(item.field, $event.target.checked)">
                      <span x-text="item.field"></span>: <span x-text="item.remoteValue"></span>
                    </label>
                  </li>
                </template>
              </ul>
              <button type="button" class="btn btn-primary btn-sm" x-show="diff.length > 0" @click="apply()" :disabled="applying" x-text="applying ? t('characters.sourceUpdateApplying') : t('characters.sourceUpdateApplyButton')"></button>
            </section>
            <section x-data="actorEntitiesFactory(actorId, 'notes')" data-testid="character-notes" style="margin-top:var(--space-4)">${
    loadBody("entities-panel.html",)
  }</section>
            <section x-data="actorEntitiesFactory(actorId, 'items')" data-testid="character-items" style="margin-top:var(--space-4)">${
    loadBody("entities-panel.html",)
  }</section>
            <section x-data="actorEntitiesFactory(actorId, 'lore-entries')" data-testid="character-lore" style="margin-top:var(--space-4)">${
    loadBody("entities-panel.html",)
  }</section>
            <section x-data="actorSystemsFactory(actorId)" data-testid="character-systems" style="margin-top:var(--space-4)">${
    loadBody("systems-panel.html",)
  }</section>
            <section x-data="actorTraitsFactory(actorId)" data-testid="character-traits" style="margin-top:var(--space-4)">${
    loadBody("traits-panel.html",)
  }</section>
            <section x-data="actorEmotionAvatarsFactory(actorId)" data-testid="character-emotion-avatars" style="margin-top:var(--space-4)">${
    loadBody("emotion-avatars-panel.html",)
  }</section>
            <section x-data="actorWardrobeFactory(actorId)" data-testid="character-wardrobe" style="margin-top:var(--space-4)">${
    loadBody("wardrobe-panel.html",)
  }</section>
            <section x-data="statAllocationFactory(actorId, '')" data-testid="character-stat-allocation" style="margin-top:var(--space-4)">${
    loadBody("stat-allocation-panel.html",)
  }</section>
          </div>
        </details>`;
}
