// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Loader for the `/dynamic/worlds/:id/detail` partial. Performs the same
 * access-gated data assembly the htmx serve path performs — world lookup,
 * `requireWorldAccess`, timeline-branch resolution, locations and chat-setup
 * templates — and projects it into a plain JSON-able view-model, so a JSON
 * `Accept` gets the data while the markup path renders the identical fragment
 * from the same object.
 *
 * Denials are not data: a missing world or a failed access check returns the
 * exact HTML empty-state the serve path returns (HTML hides existence, so the
 * JSON branch answers the same `message` with a 404 instead of leaking rows).
 */

import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { listTimelineEntries, type TimelineEntry, } from "../../../story/timeline/world-timeline";
import { safeJsonParse, } from "../../../utils";
import { requireWorldAccess, } from "../../worlds/access";
import { htmlResponse, } from "../layout";
import { TIMELINE_EVENT_CAP, } from "../world-timeline-events";
import { defaultTranslator, } from "../worlds-list";

/** One location row as the fragment's Alpine `locations` array binds it. */
export interface WorldDetailLocation {
  id: string;
  name: string;
  description: string | null;
  world_id: string;
  /** Name of the location's bound public-chat template, or `null` when custom. */
  templateName: string | null;
  /** True when the bound template is the default `template-world`. */
  templateIsDefault: boolean;
}

/** One chat-setup template as the fragment's `templates` dropdown binds it. */
export interface WorldDetailTemplate {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  features: string[];
}

/**
 * The world-detail data the fragment renders, raw (escaping is the
 * renderer's job). `locations` and `templates` are the exact arrays the HTML
 * path serializes into its Alpine `x-data`, and `timelineEvents`/
 * `branchName` are the exact inputs of `renderTimelineEvents`.
 */
export interface WorldDetailViewModel {
  worldId: string;
  /** Raw world name; escaping is the renderer's job. */
  name: string;
  description: string;
  lore: string;
  /** Resolved timeline branch display name, `null` for the implicit prime. */
  branchName: string | null;
  timelineEvents: TimelineEntry[];
  locations: WorldDetailLocation[];
  templates: WorldDetailTemplate[];
}

/**
 * The loader's outcome: the view-model, or the denial the htmx path shows —
 * `message` is the same not-found text for the JSON 404, `response` the
 * exact HTML empty-state the serve path returns.
 */
export type WorldDetailLoad =
  | { ok: true; viewModel: WorldDetailViewModel }
  | { ok: false; message: string; response: Response };

/**
 * @param worldId
 * @param database
 * @returns the world row for the detail view, or null when absent
 */
export async function loadWorldDetailViewModel(
  worldId: string,
  database: Kysely<DB>,
): Promise<any> {
  const world = await database.selectFrom("worlds",).selectAll().where("id", "=", worldId,).executeTakeFirst();
  return world ?? null;
}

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
 * Run the access check first, then assemble the world-detail view-model.
 * @param worldId - world to load
 * @param database - database handle
 * @param userId - caller id (null when anonymous)
 * @param userRole - caller role (null when anonymous)
 * @param timelineId - branch to scope events to; absent falls back to the
 *   caller's persisted selection, unknown to the `prime` branch
 * @param t - request translator for the denial message
 * @returns the view-model, or the denial (`message` + the HTML empty-state)
 */
export async function loadWorldDetailAccessedViewModel(
  worldId: string,
  database: Kysely<DB>,
  userId: string | null,
  userRole: string | null,
  timelineId?: string | null,
  t?: (key: string,) => string,
): Promise<WorldDetailLoad> {
  const tr = t ?? defaultTranslator;
  const world = await loadWorldDetailViewModel(worldId, database,);

  // Mirror the API: owner, admin, member, or public-visibility may view.
  // requireWorldAccess hides existence (World not found) from outsiders.
  if (!world || await requireWorldAccess(database, worldId, userId, userRole,)) {
    const message = tr("worlds.notFound",);
    return {
      ok: false,
      message,
      response: htmlResponse(`<div class="empty-state" style="padding: var(--space-12)">
      <div class="icon">⚠️</div>
      <div class="title">${message}</div>
    </div>`,),
    };
  }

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

  return {
    ok: true,
    viewModel: {
      worldId,
      name: world.name,
      description: world.description ?? "",
      lore: world.lore ?? "",
      branchName,
      timelineEvents,
      locations: Array.from(locations, (l,) => ({
        id: l.id,
        name: l.name,
        description: l.description,
        world_id: l.world_id,
        templateName: locationTemplate.get(l.id,)?.name ?? null,
        templateIsDefault: locationTemplate.get(l.id,)?.isDefault ?? false,
      }),),
      templates: Array.from(templates, (t,) => ({
        id: t.id,
        slug: t.slug,
        name: t.name,
        description: t.description,
        features: parseFeaturesJson(t.features,),
      }),),
    },
  };
}
