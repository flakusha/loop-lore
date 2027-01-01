// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Inline `key=value` filter parsing shared by the harness run and queue panes.
 *
 * The routes own validation; these helpers only mirror their contract so a
 * typo fails before the request goes out.
 */

import type { HarnessQueueFilters, HarnessRunFilters, } from "./api";

/**
 * Split a space-separated `key=value` list.
 * @throws when a token has no key or no separator
 */
function parseFilterPairs(raw: string,): Record<string, string> {
  const pairs: Record<string, string> = {};
  for (const part of raw.split(/\s+/,)) {
    if (part === "") { continue; }
    const eq = part.indexOf("=",);
    if (eq <= 0) { throw new Error(`expected key=value, got "${part}"`,); }
    pairs[part.slice(0, eq,)] = part.slice(eq + 1,);
  }

  return pairs;
}

/**
 * Render active filters back into the prompt.
 * @param filters - active filters
 */
export function formatFilterPairs(filters: Record<string, string | number | undefined>,): string {
  return Object.entries(filters,)
    .filter(([, value,],) => value !== undefined && value !== "")
    .map(([key, value,],) => `${key}=${String(value,)}`)
    .join(" ",);
}

/**
 * Validate the typed run-filter pairs against the route contract.
 * @throws on an unknown key
 */
export function parseRunFilters(raw: string,): HarnessRunFilters {
  const filters: HarnessRunFilters = {};
  for (const [key, value,] of Object.entries(parseFilterPairs(raw,),)) {
    switch (key) {
      case "model":
        filters.model = value;
        break;
      case "profile":
        filters.profile = value;
        break;
      case "taskType":
        filters.taskType = value;
        break;
      case "result":
        filters.result = value;
        break;
      case "turnId":
        filters.turnId = value;
        break;
      default:
        throw new Error(`unknown run filter "${key}" (model|profile|taskType|result|turnId)`,);
    }
  }

  return filters;
}

/**
 * Validate the typed queue-filter pairs against the route contract.
 * @throws on an unknown key or a non-positive limit
 */
export function parseQueueFilters(raw: string,): HarnessQueueFilters {
  const filters: HarnessQueueFilters = {};
  for (const [key, value,] of Object.entries(parseFilterPairs(raw,),)) {
    if (key === "status" || key === "batchId") {
      filters[key] = value;
    } else if (key === "limit") {
      const limit = Number(value,);
      if (!Number.isSafeInteger(limit,) || limit <= 0) {
        throw new Error("limit must be a positive integer",);
      }

      filters.limit = limit;
    } else {
      throw new Error(`unknown queue filter "${key}" (status|batchId|limit)`,);
    }
  }

  return filters;
}
