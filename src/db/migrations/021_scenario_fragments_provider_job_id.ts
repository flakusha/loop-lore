// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 021_scenario_fragments_provider_job_id — durable provider render handle.
 *
 * TASK-validate-interrupted-work-against-provider-completion-before: the run
 * pipeline stamps the ComfyUI prompt id here right after submission, so the
 * boot restart sweep can ask the provider whether an interrupted render
 * actually finished and adopt its outputs instead of failing the fragment
 * (src/generation/ivss/restart-reconcile.ts). Nullable: rows predating the
 * stamp, and fragments whose backend carries no such id (honkbox offload),
 * stay unadoptable and are failed at boot exactly as before.
 */
import { type Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema.alterTable("scenario_fragments",)
    .addColumn("provider_job_id", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.alterTable("scenario_fragments",)
    .dropColumn("provider_job_id",)
    .execute();
}
