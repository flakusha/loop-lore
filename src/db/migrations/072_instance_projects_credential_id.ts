// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 072_instance_projects_credential_id — bind enrolment rows to the
 * enroling credential (D-5 hardening).
 *
 * `credential_id` is the `agent_tokens`/`integration_tokens` row id of the
 * external-agent caller that enrolled the instance; NULL for
 * admin/internal-service enrolments and for pre-binding legacy rows. The
 * enroling credential owns the row's lifecycle: a different external-agent
 * credential cannot re-enrol (409) or heartbeat/revoke (404) a row bound to
 * another credential. NULL rows follow the project-scope rule only.
 * Internal only — never serialized on the wire.
 */
import type { Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("instance_projects",)
    .addColumn("credential_id", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("instance_projects",)
    .dropColumn("credential_id",)
    .execute();
}
