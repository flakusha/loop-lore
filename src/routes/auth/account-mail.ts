// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Transactional account mail over the existing message bridge. Production
 * builds that bridge with the real SMTP transport (src/routes/v1/base-surface);
 * an unconfigured or failing bridge returns a typed failure, never a fake
 * success.
 */
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { readMfaEmailSender, } from "../../auth/channels/email";
import type { DB, } from "../../db/schema";
import type { MessageBridge, } from "../../integrations/bridge";

/** Options for {@link sendAccountMail}. */
export interface SendAccountMailOptions {
  database: Kysely<DB>;
  bridge: MessageBridge | undefined;
  to: string;
  subject: string;
  body: string;
  now?: () => number;
}

/** Typed delivery outcome. */
export type AccountMailResult = { ok: true } | { ok: false; message: string };

/**
 * Send one account message through the configured outbound email adapter.
 * @throws {Error} When sender lookup fails.
 * @param options Database, bridge, recipient, subject and body.
 * @returns Delivery success or the bridge's failure message.
 */
export async function sendAccountMail(options: SendAccountMailOptions,): Promise<AccountMailResult> {
  const { database, bridge, to, subject, body, now = Date.now, } = options;
  if (!bridge) { return { ok: false, message: "Email delivery is not configured", }; }

  const sent = await bridge.send(to, {
    id: randomUUID(),
    author: await readMfaEmailSender({ database, },),
    target: to,
    // The email adapter owns RFC 5322 framing and drops the subject field, so
    // the subject is carried as the first body line.
    body: `${subject}\n\n${body}`,
    timestamp: now(),
  },);

  return sent.ok ? { ok: true, } : { ok: false, message: sent.message, };
}
