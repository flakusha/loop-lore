// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * World dashboard list data — previews for the worlds list page
 * (TASK-world-dashboard). Loads per-world location/NPC counts and the
 * current conditions (weather, time of day sampled from the world's
 * freshest location_state) in a fixed number of queries, and renders the
 * world cards. The world detail page's time/weather widget uses the richer
 * engine-backed SSE stream (routes/worlds/world-stream.ts); the list keeps
 * this cheap read-only sample so one dashboard render stays O(1) queries.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import type { TranslatorFn, } from "../../i18n/types";
import { createI18nContext, } from "../../middleware/i18n";
import { jsonParseOr, } from "../../utils";
import { toDate, } from "../../utils/date";
import { escapeHtml, } from "./layout";

export const defaultTranslator = createI18nContext("en",).t;

/** License terms shown in the world list card summary. */
export interface WorldListLicense {
  kind: string;
  spdxId: string | null;
  licenseText: string | null;
  attributionAuthor: string | null;
  attributionUrl: string | null;
  attributionNotice: string | null;
  allowedUse: string[];
  prohibitedUse: string[];
}

/** A world plus its dashboard preview data. */
export interface WorldListCard {
  id: string;
  name: string;
  description: string | null;
  updatedAt: string | null;
  locationCount: number;
  npcCount: number;
  timeOfDay: string | null;
  weather: string | null;
  license: WorldListLicense | null;
}

/** A world row with only the fields the card needs. */
export interface WorldListRow {
  id: string;
  name: string;
  description: string | null;
  updated_at: string | null;
}

function parseListFlagArray(raw: string,): string[] {
  const parsed = jsonParseOr<unknown>(raw, null,);
  if (!Array.isArray(parsed,)) { return []; }
  return parsed.filter((flag,): flag is string => typeof flag === "string");
}

function decodeListLicense(row: {
  spdx_or_custom: string;
  spdx_id: string | null;
  license_text: string | null;
  attribution: string;
  allowed_use: string;
  prohibited_use: string;
},): WorldListLicense {
  const attr = jsonParseOr<Record<string, unknown>>(row.attribution, {},);
  const attrText = (key: "author" | "url" | "notice",): string | null => {
    if (typeof attr !== "object" || attr === null || !(key in attr)) { return null; }
    const value = attr[key];
    return typeof value === "string" && value.trim() !== "" ? value : null;
  };

  return {
    kind: row.spdx_or_custom,
    spdxId: row.spdx_id,
    licenseText: row.license_text,
    attributionAuthor: attrText("author",),
    attributionUrl: attrText("url",),
    attributionNotice: attrText("notice",),
    allowedUse: parseListFlagArray(row.allowed_use,),
    prohibitedUse: parseListFlagArray(row.prohibited_use,),
  };
}

/**
 * Distinct NPC actor ids mentioned across a world's location_states,
 * aggregated from the raw npcs_present JSON columns.
 * @param statesByWorld
 * @param worldId
 */
function countDistinctNpcs(
  statesByWorld: Map<string, Array<{ world_id: string; npcs_present: string }>>,
  worldId: string,
): number {
  const ids = new Set<string>();
  for (const s of statesByWorld.get(worldId,) ?? []) {
    const parsed = jsonParseOr<unknown>(s.npcs_present, null,);
    if (!Array.isArray(parsed,)) { continue; }
    for (const id of parsed) {
      if (typeof id === "string") { ids.add(id,); }
    }
  }

  return ids.size;
}

/**
 * Load dashboard preview data for the given worlds. Four queries total,
 * regardless of world count (locations, location_states, world_licenses, and
 * none for worlds themselves — rows are passed in).
 * @param database
 * @param worlds
 * @returns one card per world, with location/NPC counts and the freshest conditions
 */
export async function loadWorldListCards(
  database: Kysely<DB>,
  worlds: WorldListRow[],
): Promise<WorldListCard[]> {
  if (worlds.length === 0) { return []; }
  const worldIds = Array.from(worlds, (w,) => w.id,);

  const locationCounts = await database
    .selectFrom("locations",)
    .select((eb,) => ["world_id", eb.fn.countAll<number>().as("total",),])
    .where("world_id", "in", worldIds,)
    .groupBy("world_id",)
    .execute();

  const countByWorld = new Map(locationCounts.map((r,) => [r.world_id, Number(r.total,),]),);

  const states = await database
    .selectFrom("location_states",)
    .select(["world_id", "npcs_present", "time_of_day", "weather", "updated_at",],)
    .where("world_id", "in", worldIds,)
    .orderBy("updated_at", "asc",)
    .execute();

  const statesByWorld = new Map<string, typeof states>();
  for (const s of states) {
    const bucket = statesByWorld.get(s.world_id,);
    if (bucket) { bucket.push(s,); }
    else { statesByWorld.set(s.world_id, [s,],); }
  }

  const licenses = await database
    .selectFrom("world_licenses",)
    .select(["world_id", "spdx_or_custom", "spdx_id", "license_text", "attribution", "allowed_use", "prohibited_use",],)
    .where("world_id", "in", worldIds,)
    .execute();

  const licenseByWorld = new Map(licenses.map((row,) => [row.world_id, decodeListLicense(row,),]),);

  return worlds.map((w,) => {
    const worldStates = statesByWorld.get(w.id,) ?? [];
    // States were ordered ascending by updated_at, so the last one is the
    // freshest location-level sample; the world conditions engine holds the
    // world-scoped values the detail page widget displays.
    const freshest = worldStates[worldStates.length - 1];
    return {
      id: w.id,
      name: w.name,
      description: w.description,
      updatedAt: w.updated_at,
      locationCount: countByWorld.get(w.id,) ?? 0,
      npcCount: countDistinctNpcs(statesByWorld, w.id,),
      timeOfDay: freshest?.time_of_day ?? null,
      weather: freshest?.weather ?? null,
      license: licenseByWorld.get(w.id,) ?? null,
    };
  },);
}

/**
 * Human-relative age of an ISO timestamp against `now`
 * ("just now" / "5m ago" / "3h ago" / "2d ago" / the date itself).
 * @param iso
 * @param nowMs
 * @returns the human-relative age label
 */
export function formatRelativeAge(
  iso: string | null,
  nowMs: number,
  translate: TranslatorFn = defaultTranslator,
): string {
  if (!iso) { return translate("worlds.ageNever",); }
  const then = toDate(iso,).getTime();
  if (Number.isNaN(then,)) { return translate("worlds.ageNever",); }

  const seconds = Math.max(0, Math.floor((nowMs - then) / 1000,),);
  if (seconds < 60) { return translate("worlds.ageJustNow",); }
  const minutes = Math.floor(seconds / 60,);
  if (minutes < 60) { return translate("worlds.ageMinutes", { count: minutes, },); }
  const hours = Math.floor(minutes / 60,);
  if (hours < 24) { return translate("worlds.ageHours", { count: hours, },); }
  const days = Math.floor(hours / 24,);
  if (days < 30) { return translate("worlds.ageDays", { count: days, },); }
  return toDate(then,).toISOString().slice(0, 10,);
}

function licenseKindLabel(kind: string, translate: (key: string,) => string,): string {
  const key = kind === "spdx"
    ? "worlds.license.kindSpdx"
    : kind === "custom"
    ? "worlds.license.kindCustom"
    : null;

  if (!key) { return kind.replaceAll("_", " ",); }
  const label = translate(key,);
  return label === key || label === "" ? kind.replaceAll("_", " ",) : label;
}

function licenseUseFlagLabel(flag: string, translate: (key: string,) => string,): string {
  const key = `worlds.license.useFlags.${flag}`;
  const label = translate(key,);
  return label === key || label === "" ? flag.replaceAll("_", " ",) : label;
}

/** Compact license tags for a list card. */
function renderWorldLicenseSummary(
  license: WorldListLicense | null,
  translate: (key: string,) => string,
): string {
  if (!license) { return ""; }
  let terms = license.spdxId ?? "";
  if (license.kind !== "spdx" || terms === "") {
    const text = (license.licenseText ?? "").trim();
    terms = text.length > 80 ? `${text.slice(0, 80,)}…` : text;
  }

  if (terms === "") { terms = license.kind; }
  const kindLabel = licenseKindLabel(license.kind, translate,);
  const tags: string[] = [`<span class="tag">⚖ ${escapeHtml(kindLabel,)} ${escapeHtml(terms,)}</span>`,];

  const attributionParts: string[] = [];
  if (license.attributionAuthor) { attributionParts.push(license.attributionAuthor,); }
  if (license.attributionUrl) { attributionParts.push(license.attributionUrl,); }
  if (license.attributionNotice) { attributionParts.push(license.attributionNotice,); }
  if (attributionParts.length > 0) {
    tags.push(`<span class="tag">© ${escapeHtml(attributionParts.join(" · ",),)}</span>`,);
  }

  for (const flag of license.allowedUse) {
    tags.push(`<span class="tag">✓ ${escapeHtml(licenseUseFlagLabel(flag, translate,),)}</span>`,);
  }

  for (const flag of license.prohibitedUse) {
    tags.push(`<span class="tag">✗ ${escapeHtml(licenseUseFlagLabel(flag, translate,),)}</span>`,);
  }

  return `<div class="world-license" data-testid="world-license-summary">${tags.join("",)}</div>`;
}

/**
 * Render one world card for the worlds list (conditions badges + previews).
 * @param card
 * @param nowMs
 * @param translate request translator for localized license labels
 * @returns the HTML markup for one world card
 */
export function renderWorldCard(
  card: WorldListCard,
  nowMs: number,
  translate: TranslatorFn = defaultTranslator,
): string {
  const conditions: string[] = [];
  if (card.timeOfDay) { conditions.push(`<span class="condition">🕑 ${escapeHtml(card.timeOfDay,)}</span>`,); }
  if (card.weather) { conditions.push(`<span class="condition">🌦 ${escapeHtml(card.weather,)}</span>`,); }
  const conditionsHtml = conditions.length > 0
    ? `<div class="world-conditions">${conditions.join("",)}</div>`
    : "";

  const licenseHtml = renderWorldLicenseSummary(card.license, translate,);

  return `<div class="world-card" x-on:click="window.location.assign('/worlds/${card.id}')" data-testid="world-card-${card.id}">
    <div class="world-header"><h3 class="world-name">${escapeHtml(card.name,)}</h3><span class="world-id">${
    escapeHtml(translate("worlds.cardId", { id: card.id, },),)
  }</span></div>
    <div class="world-description">${escapeHtml(card.description ?? "",)}</div>
    ${conditionsHtml}
    ${licenseHtml}
    <div class="world-meta">
      <span class="tag">📍 ${escapeHtml(translate("worlds.cardLocations", { count: card.locationCount, },),)}</span>
      <span class="tag">👤 ${escapeHtml(translate("worlds.cardNpcs", { count: card.npcCount, },),)}</span>
      <span class="tag">📅 ${escapeHtml(formatRelativeAge(card.updatedAt, nowMs, translate,),)}</span>
    </div>
  </div>`;
}
