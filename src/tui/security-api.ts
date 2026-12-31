// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI HTTP layer for encryption status + per-user key management.
 *
 * Routes verified in src/routes/message-encryption.ts and
 * src/routes/key-management.ts, mounted under `/api/v1`:
 *   GET    /api/v1/encryption/status
 *   GET    /api/v1/keys
 *   POST   /api/v1/keys          { name } -> { id, name, status }
 *   POST   /api/v1/keys/rotate   -> { id, status, message }
 *   DELETE /api/v1/keys/:id      -> { id, status, message }
 *
 * POST /keys returns NO secret material (verified: key-management.ts builds
 * `{ id, name, status }` only), so nothing here carries a once-only secret.
 * There is no migrate/verify encryption route on the server; those helpers
 * are deliberately absent rather than pointed at invented endpoints.
 */
import { safeFetch as _realFetch, } from "../utils";
import { API_BASE, } from "./chat";

/** Result of any security-api call. */
export type SecurityResult<T,> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number };

/** GET /encryption/status payload. */
export interface EncryptionStatus {
  encryptionEnabled: boolean;
  anonymousMode: boolean;
}

/** One row of GET /keys. */
export interface KeyRow {
  id: string;
  actorId: string;
  name: string;
  keyType: string;
  status: string;
  createdAt: string;
  expiresAt: string | null;
}

/** POST /keys payload (no secret material — see module doc). */
export interface CreateKeyData {
  id: string;
  name: string;
  status: string;
}

/** POST /keys/rotate and DELETE /keys/:id payload. */
export interface KeyMutationData {
  id: string;
  status: string;
  message: string;
}

let _fetch = _realFetch;

/** Swap the HTTP client (tests only). */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

interface CallOptions {
  method?: string;
  body?: unknown;
}

/** One authenticated JSON call against `/api/v1...` (bare payloads). */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  options: CallOptions = {},
): Promise<SecurityResult<T>> {
  try {
    const result = await _fetch<T>(`${API_BASE}/api/v1${path}`, {
      method: options.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      body: options.body,
      handle401: false,
    },);

    if (!result.ok) {
      return {
        ok: false,
        error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message,
        status: result.status,
      };
    }

    return { ok: true, data: result.data, };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/** GET /encryption/status. */
export function loadEncryptionStatus(options: {
  sessionToken?: string;
} = {},): Promise<SecurityResult<EncryptionStatus>> {
  return call<EncryptionStatus>("/encryption/status", options.sessionToken,);
}

/** GET /keys — list the caller's actor keys (metadata only). */
export function listKeys(options: {
  sessionToken?: string;
} = {},): Promise<SecurityResult<{ keys: KeyRow[] }>> {
  return call<{ keys: KeyRow[] }>("/keys", options.sessionToken,);
}

/** POST /keys — generate a new named key. Response carries no secret material. */
export function createKey(options: {
  name: string;
  sessionToken?: string;
},): Promise<SecurityResult<CreateKeyData>> {
  return call<CreateKeyData>("/keys", options.sessionToken, {
    method: "POST",
    body: { name: options.name, },
  },);
}

/** POST /keys/rotate — rotate the primary key (old key marked expired). */
export function rotateKey(options: {
  sessionToken?: string;
} = {},): Promise<SecurityResult<KeyMutationData>> {
  return call<KeyMutationData>("/keys/rotate", options.sessionToken, {
    method: "POST",
    body: {},
  },);
}

/** DELETE /keys/:id — irreversibly revoke a key. */
export function revokeKey(options: {
  id: string;
  sessionToken?: string;
},): Promise<SecurityResult<KeyMutationData>> {
  return call<KeyMutationData>(`/keys/${encodeURIComponent(options.id,)}`, options.sessionToken, {
    method: "DELETE",
  },);
}
