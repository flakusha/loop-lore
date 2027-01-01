// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness route plugin composer. The route groups live in sibling
 * sub-plugin modules (`reports.ts`, `settings-profiles.ts`,
 * `projects.ts`, `transcripts.ts`, `turn-cancel.ts`, `index-runs.ts`,
 * `index-settings.ts`); this module mounts them in their original order
 * behind the same prefixes/guards.
 */
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { harnessChatQueueRoutes, } from "./chat-queue";
import { harnessRunRoutes, } from "./index-runs";
import { harnessSettingsRoutes, } from "./index-settings";
import { projectRoutes, } from "./projects";
import { reportRoutes, } from "./reports";
import { profileRoutes, } from "./settings-profiles";
import { harnessTranscriptRoutes, } from "./transcripts";
import { harnessTurnCancelRoutes, } from "./turn-cancel";

/**
 * Build the harness route plugin.
 * @param opts - injected database handle (the settings write path persists
 *   through `system_config`, like every other admin surface plugin).
 * @param prefix - Mount prefix. Admin-gated like the rest of the admin
 *   surface, so the default is the versioned root.
 * @returns The Elysia plugin, ready for `.use()`.
 */
export function harnessRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api/v1",) {
  return new Elysia({ name: "harness", },)
    .use(reportRoutes({ database, }, prefix,),)
    // Mounted outside the guard below: the sub-plugin guards itself (same
    // `admin.system` permission as every endpoint here).
    .use(profileRoutes({ database, }, prefix,),)
    // Project summaries (P1): self-guarded `admin.system` inside the
    // sub-plugin; mounted outside the blanket guard like profileRoutes.
    .use(projectRoutes({ database, }, prefix,),)
    .use(harnessTranscriptRoutes({ database, }, prefix,),)
    // Direct-turn cancel (TASK-harness-turn-cancel): self-guarded like the
    // permission surface (authenticated caller; the admission cascade is
    // re-run inside the cancel), so it mounts outside the admin guard.
    .use(harnessTurnCancelRoutes({ database, }, prefix,),)
    // Chat-surface queue enqueue (TASK-chat-queue-enqueue-member-gated-per-user-cap):
    // member-gated and self-guarded (not admin-only), mounted outside the
    // admin guard; the envelope cap is enforced atomically in the queue store.
    .use(harnessChatQueueRoutes({ database, }, prefix,),)
    // Runs/stats/files and settings groups: self-guarded `admin.system`
    // inside their sub-plugins, as the blanket guard did inline before.
    .use(harnessRunRoutes(prefix,),)
    .use(harnessSettingsRoutes({ database, }, prefix,),);
}
