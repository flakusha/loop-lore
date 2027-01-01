// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { DataMigration, } from "./types";

/**
 * Static data-migration registry (bundle-safe).
 *
 * No data migrations exist in tree today — filesystem discovery found
 * zero versioned migration files, so the registry is empty and behavior
 * matches the previous discovery result. Register future ones here.
 */
export const dataMigrations: readonly DataMigration[] = [];
