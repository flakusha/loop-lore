// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Single source of truth for the two option/context shapes route handlers were
// each re-declaring locally. Only the plain shapes live here: files whose copy
// carries extra fields keep their own declaration.

import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";

/** Identity resolved for the current request; both fields are null when unauthenticated. */
export interface AuthContext {
  userId: string | null;
  userRole: string | null;
}

/** Minimal route-handler options: the database handle and nothing else. */
export interface HandlerOpts {
  database: Kysely<DB>;
}

/** Route-handler options that also carry the server config. */
export interface ConfigHandlerOpts extends HandlerOpts {
  config: Config;
}
