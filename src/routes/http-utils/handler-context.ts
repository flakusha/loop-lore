// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Single source of truth for the two option/context shapes route handlers were
// each re-declaring locally. Only the plain shapes live here: files whose copy
// carries extra fields keep their own declaration.

import type { Context, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import type { TranslatorFn, } from "../../i18n/types";
import type { PrincipalKind, } from "../../middleware/types";

/** Identity resolved for the current request; both fields are null when unauthenticated. */
export interface AuthContext {
  userId: string | null;
  userRole: string | null;
}

/**
 * Route-handler context carrying the identity fields the global auth derive
 * in `src/elysia-app.ts` attaches at runtime. Elysia base `Context` does not
 * model them, so the shape is only reachable through {@link requestAuth}
 * rather than as a handler parameter annotation (Elysia infers its own
 * context type from the route schema).
 */
export type AuthCtx = Context & AuthContext;

/** Every auth field the global derive attaches, as route helpers consume it. */
export interface AuthFields extends AuthContext {
  sessionId: string | null;
  principalKind: PrincipalKind;
  /** i18n translator attached by the same derive; absent in bare test contexts. */
  t?: TranslatorFn;
}

/**
 * Read the derive's auth fields off an Elysia handler context. Elysia base
 * `Context` does not model them, so this is the single boundary cast for
 * identity reads; callers stay cast-free.
 * @param ctx - any Elysia handler context (or a test double carrying the fields)
 * @returns the derived identity, with absent fields normalized to null
 */
export function requestAuth(ctx: unknown,): AuthFields {
  const derived = ctx as Partial<AuthFields>;
  return {
    userId: derived.userId ?? null,
    userRole: derived.userRole ?? null,
    sessionId: derived.sessionId ?? null,
    // The derive always resolves a kind in production; bare test contexts
    // may omit it, which the cast preserves as today's runtime value.
    principalKind: derived.principalKind as PrincipalKind,
    t: derived.t,
  };
}

/** Minimal route-handler options: the database handle and nothing else. */
export interface HandlerOpts {
  database: Kysely<DB>;
}

/** Route-handler options that also carry the server config. */
export interface ConfigHandlerOpts extends HandlerOpts {
  config: Config;
}
