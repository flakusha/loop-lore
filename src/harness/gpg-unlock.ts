// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { giwtBlockedBySigning, runPinnedGiwt, } from "../agent/api/commit";
import type { GiwtResult, RunGiwt, } from "../agent/api/types";
import { runGit, } from "./run-context";
import type { WorkCredentials, WorkPrincipal, } from "./work-credentials";

export const DEFAULT_GPG_UNLOCK_TTL_MS = 8 * 60 * 60 * 1000;

export interface GpgUnlockOptions {
  cwd?: string;
  runner?: RunGiwt;
  ttlMs?: number;
  now?: () => number;
}

interface CacheEntry {
  expiresAt: number;
}

const GPG_UNLOCK_CACHE_MAX_ENTRIES = 256;
const cache = new Map<string, CacheEntry>();

function pruneGpgUnlockCache(now: number = Date.now(),): void {
  for (const [key, entry,] of cache) {
    if (entry.expiresAt <= now) { cache.delete(key,); }
  }

  while (cache.size >= GPG_UNLOCK_CACHE_MAX_ENTRIES && cache.size > 0) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) { break; }
    cache.delete(oldestKey,);
  }
}

export function gpgUnlockCacheKey(principal: WorkPrincipal, keyId: string | undefined,): string {
  return `${principal.userId ?? ""}\u0000${principal.kind}\u0000${keyId ?? ""}`;
}

export function clearGpgUnlockCache(): void {
  cache.clear();
}

export function gpgUnlockCacheSize(): number {
  return cache.size;
}

export function isGpgUnlockCached(
  principal: WorkPrincipal,
  keyId: string | undefined,
  now: () => number = Date.now,
): boolean {
  const key = gpgUnlockCacheKey(principal, keyId,);
  const entry = cache.get(key,);
  if (!entry) { return false; }
  if (entry.expiresAt <= now()) {
    cache.delete(key,);
    return false;
  }

  return true;
}

function resolvePassphrase(ref: string | undefined,): string | undefined {
  if (!ref) { return undefined; }
  const fromEnv = process.env[ref];
  if (typeof fromEnv === "string" && fromEnv !== "") { return fromEnv; }
  return undefined;
}

function detectRoot(): string {
  try {
    return runGit(["rev-parse", "--show-toplevel",],) || process.cwd();
  } catch {
    return process.cwd();
  }
}

export async function unlockGpg(
  principal: WorkPrincipal,
  creds: WorkCredentials,
  options: GpgUnlockOptions = {},
): Promise<{ ok: boolean; error?: string }> {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? DEFAULT_GPG_UNLOCK_TTL_MS;
  const keyId = creds.gpgKeyId;
  const key = gpgUnlockCacheKey(principal, keyId,);

  const existing = cache.get(key,);
  if (existing && existing.expiresAt > now()) {
    return { ok: true, };
  }

  if (existing) { cache.delete(key,); }

  const cwd = options.cwd ?? detectRoot();
  const runner: RunGiwt = options.runner ?? runPinnedGiwt;

  const passphrase = resolvePassphrase(creds.passphraseRef,);
  const prevPassphrase = process.env.GIT_GPG_PASSPHRASE;
  if (passphrase !== undefined) {
    process.env.GIT_GPG_PASSPHRASE = passphrase;
  }

  let last: GiwtResult | undefined;
  let attempts = 0;
  try {
    while (attempts < 2) {
      attempts += 1;
      try {
        const result = await runner({ cwd, command: "gpg-unlock", args: [], },);
        last = result;
        const ok = result.code === 0 && !giwtBlockedBySigning(result,);
        if (ok) {
          pruneGpgUnlockCache(now(),);
          cache.set(key, { expiresAt: now() + ttlMs, },);
          pruneGpgUnlockCache(now(),);
          return { ok: true, };
        }
      } catch {
        // swallow; retry once
      }

      if (attempts >= 2) { break; }
    }
  } finally {
    if (passphrase !== undefined) {
      if (prevPassphrase === undefined) {
        delete process.env.GIT_GPG_PASSPHRASE;
      } else {
        process.env.GIT_GPG_PASSPHRASE = prevPassphrase;
      }
    }
  }

  const detail = last
    ? `${last.stdout}\n${last.stderr}`.trim()
    : "giwt gpg-unlock could not be started";

  const blocked = last ? giwtBlockedBySigning(last,) : false;
  const hint = blocked
    ? "GPG unlock blocked (pinentry/cold agent) — unlock the key manually; the server never stores a passphrase."
    : detail;

  return { ok: false, error: hint.slice(0, 2_000,), };
}
