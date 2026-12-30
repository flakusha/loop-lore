// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Shared JSON helpers for transcript adapters. */
import { safeJsonParse, } from "../../../../utils";

export type JsonObj = Record<string, unknown>;

export function asObj(v: unknown,): JsonObj | null {
  return typeof v === "object" && v !== null && !Array.isArray(v,) ? v as JsonObj : null;
}

export function asStr(v: unknown,): string | undefined {
  return typeof v === "string" ? v : undefined;
}

export function asArr(v: unknown,): unknown[] {
  return Array.isArray(v,) ? v : [];
}

export function safeJson(text: string,): unknown {
  const parsed = safeJsonParse<unknown>(text,);
  return parsed.ok ? parsed.value : null;
}
