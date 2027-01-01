// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared audit-log + revoke cores for the admin token routes
 * (agent-tokens, integration-tokens). The two surfaces differ only in
 * table and audit-kind strings, threaded in as config; every wire-visible
 * body/status is unchanged.
 */
import type { Kysely, } from "kysely";
import { logEntryEnvelope, } from "../../db/log-entries";
import type { DB, } from "../../db/schema";
import { getChildLogger, } from "../../logger";
import { safeJsonStringify, } from "../../utils";
import { jsonResponse, notFoundResponse, } from "../http-utils";

/** Per-surface audit vocabulary (log message noun, event/entity types, logger). */
export interface TokenAuditKind {
  messageNoun: string;
  eventType: string;
  entityType: string;
  loggerName: string;
  errorMessage: string;
}

/** Audit vocabulary for `agent_tokens` rows. */
export const agentTokenAuditKind: TokenAuditKind = {
  messageNoun: "agent-token",
  eventType: "admin.agent_token",
  entityType: "agent_token",
  loggerName: "admin.agent-tokens",
  errorMessage: "agent-token audit write failed",
};

/** Audit vocabulary for `integration_tokens` rows. */
export const integrationTokenAuditKind: TokenAuditKind = {
  messageNoun: "integration-token",
  eventType: "admin.integration_token",
  entityType: "integration_token",
  loggerName: "admin.integration-tokens",
  errorMessage: "integration-token audit write failed",
};

/** Token tables carrying the row-value `revoked_at` stamp. */
export type RevocableTokenTable = "agent_tokens" | "integration_tokens";

/**
 * Best-effort audit row for mint/revoke (same sink as the facade audit).
 * @param database - database handle
 * @param kind - per-surface audit vocabulary
 * @param action - "mint" | "revoke" sub-action
 * @param adminId - acting admin user id
 * @param tokenId - token row id
 */
export async function auditTokenAction(
  database: Kysely<DB>,
  kind: TokenAuditKind,
  action: string,
  adminId: string,
  tokenId: string,
): Promise<void> {
  const meta = safeJsonStringify({ issuerAdminUserId: adminId, },);
  try {
    await database
      .insertInto("log_entries",)
      .values({
        ...logEntryEnvelope(6,),
        message: `admin ${kind.messageNoun} ${action}`,
        module: "admin",
        event_type: kind.eventType,
        action,
        entity_type: kind.entityType,
        entity_id: tokenId,
        user_id: adminId,
        meta: meta.ok ? meta.value : "{}",
      },)
      .execute();
  } catch (error) {
    getChildLogger(kind.loggerName,)?.error(
      kind.errorMessage,
      error instanceof Error ? error : undefined,
      { tokenId, },
    );
  }
}

/**
 * Row-VALUE revocation shared by both token tables: the row stays as the
 * audit trail and the stamp is idempotent on repeat. First revocation
 * writes the audit row; repeats return the stored stamp untouched.
 * @param database - database handle
 * @param table - token table to stamp
 * @param kind - per-surface audit vocabulary
 * @param adminId - acting admin user id
 * @param tokenId - token row id from the route params
 * @returns 200 with `{ id, revokedAt }`, or the shared 404 envelope
 */
export async function revokeTokenRow(
  database: Kysely<DB>,
  table: RevocableTokenTable,
  kind: TokenAuditKind,
  adminId: string,
  tokenId: string,
): Promise<Response> {
  const row = await database
    .selectFrom(table,)
    .select(["id", "revoked_at",],)
    .where("id", "=", tokenId,)
    .executeTakeFirst();

  if (!row) { return notFoundResponse(); }

  if (row.revoked_at === null) {
    const revokedAt = new Date().toISOString();
    await database
      .updateTable(table,)
      .set({ revoked_at: revokedAt, },)
      .where("id", "=", row.id,)
      .execute();

    await auditTokenAction(database, kind, "revoke", adminId, row.id,);
    return jsonResponse({ data: { id: row.id, revokedAt, }, },);
  }

  return jsonResponse({ data: { id: row.id, revokedAt: row.revoked_at, }, },);
}
