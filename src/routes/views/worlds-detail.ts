// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { jsonStringifyOr, } from "../../utils";
import { escapeJsonForScript, } from "./escape-html";
import { escapeHtml, htmlResponse, } from "./layout";
import { loadWorldDetailAccessedViewModel, type WorldDetailViewModel, } from "./view-models/world-detail";
import { renderTimelineEvents, } from "./world-timeline-events";

/**
 * Render the world-detail fragment from its access-gated view-model. Escapes
 * every raw field here — the loader deliberately returns the DB values.
 * @param viewModel - the loader's projection (raw fields, no markup)
 * @returns the world detail HTML fragment
 */
export function renderWorldDetailContent(
  viewModel: WorldDetailViewModel,
): string {
  const { worldId, branchName, timelineEvents, locations, templates, } = viewModel;
  const name = escapeHtml(viewModel.name,);
  const desc = escapeHtml(viewModel.description,);
  const lore = escapeHtml(viewModel.lore,);

  const templatesJson = jsonStringifyOr(templates, "[]",);
  const locationsJson = jsonStringifyOr(locations, "[]",);

  return `<div style="max-width:800px;margin:0 auto" x-data="worldDetail({ worldId: ${
    escapeHtml(escapeJsonForScript(jsonStringifyOr(worldId,),),)
  }, locations: ${escapeHtml(locationsJson,)}, templates: ${escapeHtml(templatesJson,)} })">
      <div class="form-group" style="margin-bottom:var(--space-6)">
        <h2>${name}</h2>
        <p class="description">${desc}</p>
      </div>
      <div class="form-group" style="margin-bottom:var(--space-6)">
        <label class="form-label" x-text="t('worlds.lore')"></label>
        <div class="lore-content">${lore}</div>
      </div>
      ${renderTimelineEvents(timelineEvents, branchName,)}
      <div class="form-group" style="margin-bottom:var(--space-6)">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: var(--space-3)">
          <label class="form-label" style="margin: 0" x-text="t('admin.locations') + ' (' + locationCount + ')'"></label>
          <div style="display: flex; gap: var(--space-2)">
            <button class="btn btn-secondary btn-xs" @click="showCreateLocation = !showCreateLocation" x-text="showCreateLocation ? t('common.cancel') : '+ ' + t('worlds.addLocation')"></button>
            <button class="btn btn-secondary btn-xs" @click="initializeStates()" x-text="t('worlds.initStates')"></button>
          </div>
        </div>
        <div x-show="showCreateLocation" style="margin-bottom: var(--space-3); padding: var(--space-3); background: var(--bg-secondary, #f8f9fa); border-radius: 4px; border: 1px solid var(--border-default, #e9ecef)">
          <div style="display: grid; gap: var(--space-2)">
            <input class="form-input" style="font-size: 13px" x-model="newLocationName" :placeholder="t('worlds.locationNamePlaceholder')" />
            <input class="form-input" style="font-size: 13px" x-model="newLocationDesc" :placeholder="t('worlds.descriptionOptional')" />
            <label class="form-label" style="font-size: 12px; margin: 0" x-text="t('worlds.chatTemplate')"></label>
            <select class="form-select" style="font-size: 13px" x-model="newLocationTemplateId" @change="onTemplateChange()">
              <template x-for="t in templates" :key="t.id">
                <option :value="t.id" x-text="t.name"></option>
              </template>
            </select>
            <div x-show="newLocationTemplateFeatures.length > 0" style="font-size: 12px; color: var(--text-secondary)">
              <div style="font-weight: 600; margin-bottom: 2px" x-text="t('worlds.templateFeatures')"></div>
              <ul style="margin: 0; padding-left: var(--space-4)">
                <template x-for="f in newLocationTemplateFeatures" :key="f">
                  <li x-text="f"></li>
                </template>
              </ul>
            </div>
            <button class="btn btn-primary btn-xs" @click="createLocation()" style="justify-self: flex-start" x-text="t('common.create')"></button>
          </div>
        </div>
        <div x-show="locations.length === 0" class="empty-state" style="padding: var(--space-4); font-size: 13px" x-text="t('worlds.noLocationsDefined')"></div>
        <template x-if="locations.length > 0">
          <div style="display: grid; gap: var(--space-2)">
            <template x-for="loc in locations" :key="loc.id">
              <div style="padding: var(--space-3); background: var(--bg-secondary, #f8f9fa); border-radius: 4px; border: 1px solid var(--border-default, #e9ecef); cursor: pointer" @click="expandLoc(loc.id)">
                <div style="display: flex; justify-content: space-between; align-items: center">
                  <div>
                    <strong style="font-size: 13px" x-text="loc.name"></strong>
                    <span x-show="loc.templateName && !loc.templateIsDefault" class="tag" style="margin-left: 6px; font-size: 11px" :title="t('worlds.boundNonDefaultTemplate')" x-text="t('worlds.templateTag') + loc.templateName"></span>
                    <span x-show="loc.description && expandedLoc !== loc.id" style="font-size: 12px; color: var(--text-secondary); margin-top: 2px; display: block" x-text="loc.description"></span>
                  </div>
                  <div style="display: flex; gap: 4px" @click.stop>
                    <button class="btn btn-danger btn-xs" @click="deleteLocation(loc.id)" x-text="t('common.delete')"></button>
                  </div>
                </div>
                <div x-show="expandedLoc === loc.id" @click.stop style="margin-top: var(--space-3); padding-top: var(--space-3); border-top: 1px solid var(--border-default, #e9ecef)">
                  <div style="display: grid; gap: var(--space-2)">
                    <input class="form-input" style="font-size: 13px" x-model="editLocName" />
                    <textarea class="form-input form-textarea" rows="2" style="font-size: 13px" x-model="editLocDesc" :placeholder="t('worlds.description')"></textarea>
                    <button class="btn btn-primary btn-xs" @click="saveLocation(loc.id)" style="justify-self: flex-start" x-text="t('common.save')"></button>
                  </div>
                </div>
              </div>
            </template>
          </div>
        </template>
      </div>
      <div style="display: flex; gap: var(--space-3); margin-top: var(--space-4)">
        <a href="/quests?worldId=${
    escapeHtml(encodeURIComponent(worldId,),)
  }" class="btn btn-primary btn-sm" style="text-decoration: none; display: inline-flex; align-items: center">
          x-text="t('worlds.viewQuests')"
        ></a>
      </div>
    </div>`;
}

/**
 * @param worldId
 * @param database
 * @param userId
 * @param userRole
 * @param timelineId — branch to scope events to. Must belong to this world;
 *   absent falls back to the caller's persisted selection
 *   (world_timeline_selections), unknown to the conventional `prime` branch.
 * @returns the world detail HTML fragment, empty-state when access is denied
 */
export async function serveWorldDetailContent(
  worldId: string,
  database: Kysely<DB>,
  userId: string | null,
  userRole: string | null,
  timelineId?: string | null,
  t?: (key: string,) => string,
): Promise<Response> {
  const load = await loadWorldDetailAccessedViewModel(worldId, database, userId, userRole, timelineId, t,);
  if (!load.ok) { return load.response; }

  return htmlResponse(renderWorldDetailContent(load.viewModel,),);
}
