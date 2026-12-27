// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 300
// cohesive view builder; the code tally is inflated by the TS scanner's known
// template-literal tail mis-lex on the detail fragment.

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { listTimelineEntries, } from "../../story/timeline/world-timeline";
import { jsonStringifyOr, safeJsonParse, } from "../../utils";
import { requireWorldAccess, } from "../worlds/access";
import { visibleWorldsTo, } from "./access";
import { escapeJsonForScript, } from "./escape-html";
import { escapeHtml, htmlResponse, } from "./layout";
import { renderTimelineEvents, TIMELINE_EVENT_CAP, } from "./world-timeline-events";
import { defaultTranslator, loadWorldListCards, renderWorldCard, type WorldListRow, } from "./worlds-list";

/**
 * @param raw
 */
function parseFeaturesJson(raw: string | null,): string[] {
  if (!raw) { return []; }
  const parsed = safeJsonParse(raw,);
  return parsed.ok && Array.isArray(parsed.value,)
    ? Array.from(parsed.value, String,)
    : [];
}

/**
 * @param database
 * @param userId
 * @param userRole
 * @returns the worlds list HTML fragment for this viewer
 */
export async function loadWorldsListViewModel(
  database: Kysely<DB>,
  userId: string | null,
  userRole: string | null,
): Promise<WorldListRow[]> {
  let qb = database.selectFrom("worlds",).selectAll().orderBy("name", "asc",).limit(100,);
  // Every viewer arm filters (visibleWorldsTo): anonymous callers match
  // nothing, the guest tier sees public worlds only.
  qb = qb.where(visibleWorldsTo({ userId, userRole, },),);

  const worlds = await qb.execute();
  return worlds.map((w,) => ({
    id: w.id,
    name: w.name,
    description: w.description,
    updated_at: w.updated_at,
  }));
}

async function serveWorldsListDb(
  database: Kysely<DB>,
  userId: string | null,
  userRole: string | null,
  translate?: (key: string,) => string,
): Promise<Response> {
  const worlds = await loadWorldsListViewModel(database, userId, userRole,);

  if (worlds.length === 0) {
    const tr = translate ?? defaultTranslator;
    return htmlResponse(`<div class="empty-state" style="padding: var(--space-12)">
      <div class="icon">🌍</div>
      <div class="title">${tr("worlds.noWorldsFound",)}</div>
      <div class="description">${tr("worlds.createFirstWorld",)}</div>
    </div>`,);
  }

  const items = (await loadWorldListCards(database, worlds,))
    .map((card,) => renderWorldCard(card, Date.now(), translate,))
    .join("",);

  return htmlResponse(items,);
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
export async function loadWorldDetailViewModel(
  worldId: string,
  database: Kysely<DB>,
): Promise<any> {
  const world = await database.selectFrom("worlds",).selectAll().where("id", "=", worldId,).executeTakeFirst();
  return world ?? null;
}

async function serveWorldDetailContent(
  worldId: string,
  database: Kysely<DB>,
  userId: string | null,
  userRole: string | null,
  timelineId?: string | null,
  t?: (key: string,) => string,
): Promise<Response> {
  const tr = t ?? defaultTranslator;
  const world = await loadWorldDetailViewModel(worldId, database,);

  // Mirror the API: owner, admin, member, or public-visibility may view.
  // requireWorldAccess hides existence (World not found) from outsiders.
  if (!world) {
    return htmlResponse(`<div class="empty-state" style="padding: var(--space-12)">
      <div class="icon">⚠️</div>
      <div class="title">${tr("worlds.notFound",)}</div>
    </div>`,);
  }

  if (await requireWorldAccess(database, worldId, userId, userRole,)) {
    return htmlResponse(`<div class="empty-state" style="padding: var(--space-12)">
      <div class="icon">⚠️</div>
      <div class="title">${tr("worlds.notFound",)}</div>
    </div>`,);
  }

  const name = escapeHtml(world.name,);
  const desc = escapeHtml(world.description || "",);
  const lore = escapeHtml(world.lore || "",);

  // Resolve the branch to render. An unknown or foreign timeline id silently
  // falls back to `prime` (the event-table slug default): a fragment must not
  // 404, and a foreign id must not leak branch existence. With no explicit
  // `?timeline=`, the caller's persisted selection
  // (world_timeline_selections, TASK-timeline-selection-api) is the default
  // branch; a stale selection (fork deleted — FK cascade removes the row)
  // degrades to prime the same way.
  let requestedTimeline = timelineId ?? null;
  if (!requestedTimeline && userId) {
    const selection = await database
      .selectFrom("world_timeline_selections",)
      .select("timeline_id",)
      .where("user_id", "=", userId,)
      .where("world_id", "=", worldId,)
      .executeTakeFirst();

    requestedTimeline = selection?.timeline_id ?? null;
  }

  let branchName: string | null = null;
  let eventTimeline = "prime";
  if (requestedTimeline) {
    const branch = await database
      .selectFrom("world_timelines",)
      .select(["id", "name", "is_prime",],)
      .where("id", "=", requestedTimeline,)
      .where("world_id", "=", worldId,)
      .executeTakeFirst();

    if (branch) {
      branchName = branch.name;
      // Prime events carry the `prime` slug even when the world_timelines row
      // has a uuid id; fork events carry the fork row's id.
      eventTimeline = branch.is_prime ? "prime" : branch.id;
    }
  }

  // Fetch one probe row past the cap: renderTimelineEvents shows the
  // truncated note only when the extra row proves the branch has more.
  const timelineEvents = await listTimelineEntries({
    db: database,
    worldId,
    timelineId: eventTimeline,
    limit: TIMELINE_EVENT_CAP + 1,
  },);

  const locations = await database
    .selectFrom("locations",)
    .selectAll()
    .where("world_id", "=", worldId,)
    .orderBy("name", "asc",)
    .execute();

  // Chat setup templates for the location-creation dropdown (default `world`).
  const templates = await database
    .selectFrom("chat_setup_templates",)
    .select(["id", "slug", "name", "description", "features",],)
    .orderBy("name", "asc",)
    .execute();

  const templatesJson = jsonStringifyOr(
    Array.from(templates, (t,) => ({
      id: t.id,
      slug: t.slug,
      name: t.name,
      description: t.description,
      features: parseFeaturesJson(t.features,),
    }),),
    "[]",
  );

  // Resolve each location's bound public chat template for the non-default
  // badge. A location is "default" when its public chat binds `template-world`.
  const worldChats = await database
    .selectFrom("chats",)
    .select(["current_location_id", "template_id",],)
    .where("world_id", "=", worldId,)
    .where("visibility", "=", "public",)
    .execute();

  const templateNames = new Map<string, string>(
    Array.from(templates, (t,) => [t.id, t.name,],),
  );

  const locationTemplate = new Map<string, { name: string; isDefault: boolean }>();
  for (const chat of worldChats) {
    if (!chat.current_location_id) { continue; }
    const isDefault = chat.template_id === "template-world";
    const tid = chat.template_id && templateNames.has(chat.template_id,)
      ? chat.template_id
      : null;

    locationTemplate.set(chat.current_location_id, {
      name: tid ? templateNames.get(tid,)! : "custom",
      isDefault,
    },);
  }

  const locationsJson = jsonStringifyOr(
    Array.from(locations, (l,) => ({
      id: l.id,
      name: l.name,
      description: l.description,
      world_id: l.world_id,
      templateName: locationTemplate.get(l.id,)?.name ?? null,
      templateIsDefault: locationTemplate.get(l.id,)?.isDefault ?? false,
    }),),
    "[]",
  );

  return htmlResponse(
    `<div style="max-width:800px;margin:0 auto" x-data="worldDetail({ worldId: ${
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
    </div>`,
  );
}

export { serveWorldDetailContent, serveWorldsListDb, };
