// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Provider usage/quota response parsers — OpenRouter key payload,
 * DeepL usage payload, and rate-limit header decoding shared by the
 * usage discovery fetchers.
 */
import { parseExpiryMs, toDate, } from "../../utils/date";
import type { ProviderUsageSnapshot, } from "./usage-discovery";

/** DeepL `character_limit` sentinel meaning "no cap set". */
const DEEPL_UNLIMITED = 1e12;

function asRecord(value: unknown,): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : null;
}

/** Finite number from a JSON number or numeric string, else undefined. */
export function asNum(value: unknown,): number | undefined {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value,) : value;
  return typeof n === "number" && Number.isFinite(n,) ? n : undefined;
}

function asStr(value: unknown,): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function parseOpenRouter(provider: string, body: unknown, fetchedAt: number,): ProviderUsageSnapshot {
  const root = asRecord(body,);
  const data = asRecord(root?.["data"],) ?? root;
  const budget = asRecord(data?.["effective_budget"],);
  const num = (...values: unknown[]): number | undefined => {
    for (const v of values) {
      const n = asNum(v,);
      if (n !== undefined) { return n; }
    }

    return undefined;
  };

  return {
    provider,
    source: "openrouter-key",
    fetchedAt,
    spendUsd: num(data?.["usage"], budget?.["spend_usd"],),
    limitUsd: num(data?.["limit"], budget?.["limit_usd"],),
    remainingUsd: num(data?.["limit_remaining"], budget?.["remaining_usd"],),
    resetAt: asStr(budget?.["resets_at"],),
  };
}

export function parseDeepLUsage(provider: string, body: unknown, fetchedAt: number,): ProviderUsageSnapshot {
  const data = asRecord(body,);
  const used = asNum(data?.["character_count"],);
  const limit = asNum(data?.["character_limit"],);
  const remaining = used !== undefined && limit !== undefined && limit < DEEPL_UNLIMITED
    ? Math.max(0, limit - used,)
    : undefined;

  return {
    provider,
    source: "deepl-usage",
    fetchedAt,
    tokensUsed: used,
    tokensRemaining: remaining,
  };
}

export type HeaderSource = { get(name: string,): string | null } | Record<string, string>;

export function headerGet(headers: HeaderSource, name: string,): string | undefined {
  if ("get" in headers && typeof headers.get === "function") {
    return headers.get(name,) ?? undefined;
  }

  for (const [k, v,] of Object.entries(headers as Record<string, string>,)) {
    if (k.toLowerCase() === name) { return v; }
  }

  return undefined;
}

export function parseResetAt(value: string | undefined, now: number,): string | undefined {
  if (value === undefined) { return undefined; }
  if (/^\d+$/.test(value.trim(),)) {
    const secs = asNum(value,);
    return secs !== undefined ? toDate(now + secs * 1000,).toISOString() : undefined;
  }

  return parseExpiryMs(value,) !== null ? value : undefined;
}
