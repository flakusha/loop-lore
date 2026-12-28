// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /loc-update — assistant mutation access to a location in a world.
 *
 * The command gates on `requireWorldOwner`, the mutation guard
 * `handleUpdateLocation` applies in `src/routes/worlds/locations.ts`. It does
 * not persist anything: it returns a preview action the frontend confirms
 * before calling `PUT /api/v1/worlds/:worldId/locations/:locId`.
 *
 * The read commands live in `./locations`, which re-exports
 * `parseLocationUpdates` from here.
 */

import { createI18nContext, } from "../../middleware/i18n";
import { requireWorldOwner, } from "../../routes/worlds/access";
import { safeJsonParse, safeJsonStringify, } from "../../utils";
import { toNumberOr, } from "../../utils/parse-number";
import { msg, renderMessage, sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, type SystemMessageDescriptor, } from "./registry";

/**
 * Update fields `/loc-update` accepts, keyed as the user writes them. They map
 * onto what `handleUpdateLocation` in `src/routes/worlds/locations.ts` reads
 * from the PUT body.
 */
const LOC_UPDATE_STRING_FIELDS = ["name", "description", "kind", "mobilityMode", "parentLocationId",] as const;
/** Numeric coordinate fields `/loc-update` accepts. */
const LOC_UPDATE_NUMBER_FIELDS = ["coordX", "coordY", "coordZ",] as const;

/**
 * One `key=value` pair parsed out of a `/loc-update` argument list.
 *
 * `connections` is special: its value is a JSON array of location-id strings
 * (e.g. `connections='["loc-1","loc-2"]'`), which is passed through to the
 * route's `validateConnections` check unchanged.
 */
export type LocationUpdatePatch = Partial<
  Record<
    | (typeof LOC_UPDATE_STRING_FIELDS | typeof LOC_UPDATE_NUMBER_FIELDS)[number]
    | "connections",
    string | number | string[]
  >
>;

export type ParseLocationUpdatesResult =
  | { ok: true; updates: LocationUpdatePatch }
  | { ok: false; error: string };

/**
 * Parse `key=value` update pairs from the text after the location id. Values
 * may be quoted to include spaces; unquoted values end at whitespace. Tokens
 * that are not `key=value` pairs are ignored. A repeated key is LAST-WINS: the
 * final pair overwrites earlier ones in the returned patch (only the last
 * `connections` array survives, likewise for every other field).
 * @param input - raw argument text after the location id
 * @returns ok with the allowed-field patch, or an error describing the first bad pair
 */
export function parseLocationUpdates(input: string,): ParseLocationUpdatesResult {
  const pairRe = /([a-zA-Z]+)\s*=\s*("([^"]*)"|'([^']*)'|(\S+))/g;
  const updates: LocationUpdatePatch = {};
  let matched = false;

  for (const match of input.matchAll(pairRe,)) {
    matched = true;
    const key = match[1] ?? "";
    const value = match[3] ?? match[4] ?? match[5] ?? "";

    if ((LOC_UPDATE_STRING_FIELDS as readonly string[]).includes(key,)) {
      if (key === "parentLocationId" && value === "") {
        return {
          ok: false,
          error: 'Field "parentLocationId" expects a location id, got "".',
        };
      }

      updates[key as keyof LocationUpdatePatch] = value;
      continue;
    }

    if ((LOC_UPDATE_NUMBER_FIELDS as readonly string[]).includes(key,)) {
      const num = toNumberOr(value, Number.NaN,);
      if (!Number.isFinite(num,)) {
        return { ok: false, error: `Field "${key}" expects a number, got "${value}".`, };
      }

      updates[key as keyof LocationUpdatePatch] = num;
      continue;
    }

    if (key === "connections") {
      const parsed = safeJsonParse<unknown>(value,);
      if (
        !parsed.ok ||
        !Array.isArray(parsed.value,) ||
        !parsed.value.every((id,): id is string => typeof id === "string")
      ) {
        return {
          ok: false,
          error: 'Field "connections" expects a JSON array of location ids, e.g. connections=\'["loc-1"]\'.',
        };
      }

      updates.connections = parsed.value;
      continue;
    }

    return {
      ok: false,
      error: `Unknown location field "${key}" — allowed: ${
        [...LOC_UPDATE_STRING_FIELDS, ...LOC_UPDATE_NUMBER_FIELDS, "connections",].join(", ",)
      }.`,
    };
  }

  if (!matched) {
    return {
      ok: false,
      error: 'No updates parsed — use key=value pairs, e.g. name="Rustic Tavern".',
    };
  }

  return { ok: true, updates, };
}

registerCommand("loc-update", async (args, ctx,): Promise<CommandResult> => {
  const locId = args[0];
  if (!locId) {
    return sys("assistant.locUpdate.usage",);
  }

  const db = ctx.db;
  if (!db) { return sys("assistant.locations.noDatabase",); }

  // Authorization needs `world_id`, and `world_id` lives on the location row,
  // so the row is read before the owner check — the same read-first ordering
  // `/loc-get` uses. "Missing" and "not owned" produce byte-identical
  // messages so the id cannot be used as an existence oracle.
  const DENIED = msg("assistant.entityGuard.locationDenied", { id: locId, },);
  const loc = await db
    .selectFrom("locations",)
    .select(["id", "name", "world_id",],)
    .where("id", "=", locId,)
    .executeTakeFirst();

  if (!loc) {
    return sys(DENIED,);
  }

  const denied = await requireWorldOwner(db, loc.world_id, ctx.userId ?? null, ctx.userRole ?? null,);
  if (denied) {
    return sys(DENIED,);
  }

  const parsed = parseLocationUpdates(args.slice(1,).join(" ",),);
  if (!parsed.ok) {
    return sys("assistant.locUpdate.rejected", { error: parsed.error, },);
  }

  const changes = Object.entries(parsed.updates,)
    .map(([field, value,],) => {
      const serialized = Array.isArray(value,) ? safeJsonStringify(value,) : { ok: true, value, };
      return `- **${field}** → ${serialized.ok ? serialized.value : ""}`;
    },)
    .join("\n",);

  const effects: SystemMessageDescriptor[] = [];
  if (parsed.updates.parentLocationId !== undefined) {
    effects.push(msg("assistant.locUpdate.effectReparent", { id: parsed.updates.parentLocationId, },),);
  }

  if (parsed.updates.connections !== undefined) {
    effects.push(msg("assistant.locUpdate.effectConnections",),);
  }

  if (Object.keys(parsed.updates,).some((k,) => k !== "parentLocationId" && k !== "connections")) {
    effects.push(msg("assistant.locUpdate.effectUpdatedAt",),);
  }

  return sys(
    msg("assistant.locUpdate.preview", {
      name: loc.name,
      id: locId,
      changes,
      effects: effects.length > 0
        ? msg("assistant.locUpdate.effects", {
          effects: effects.map((e,) => `- ${typeof e === "string" ? e : renderMessage(e, createI18nContext("en",).t,)}`)
            .join("\n",),
        },)
        : "",
      confirm: msg("assistant.locUpdate.confirm",),
    },),
    {
      action: "loc-update",
      actionPayload: { locId, worldId: loc.world_id, updates: parsed.updates, name: loc.name, },
    },
  );
}, { requiredRole: "member", capabilities: ["write-world", "cross-user",], },);
