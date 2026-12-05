// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Channel-routed delivery for account codes. Email travels over the existing
 * message bridge; matrix/telegram/other are typed stubs that fail closed with
 * a clear error until providers land — never a fake send.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import type { MessageBridge, } from "../../integrations/bridge";
import { type AccountMailResult, sendAccountMail, } from "./account-mail";
import { type AccountChannel, AccountChannel as Channels, } from "./account-tokens";

/** Typed delivery outcome — mirrors {@link AccountMailResult}. */
export type AccountDeliveryResult = AccountMailResult;

/** Options for {@link deliverAccountCode}. */
export interface DeliverAccountCodeOptions {
  database: Kysely<DB>;
  bridge: MessageBridge | undefined;
  channel: AccountChannel;
  to: string;
  subject: string;
  body: string;
  now?: () => number;
}

/**
 * Deliver an account code over the requested channel.
 * @param options Database, bridge, channel, destination, subject, body and clock.
 * @returns Delivery success, or a typed failure naming the unconfigured channel.
 */
export async function deliverAccountCode(
  options: DeliverAccountCodeOptions,
): Promise<AccountDeliveryResult> {
  const { database, bridge, channel, to, subject, body, now = Date.now, } = options;
  if (channel === Channels.Email) {
    return sendAccountMail({ database, bridge, to, subject, body, now, },);
  }

  // ponytail: one fail-closed arm per future provider; split into per-channel
  // modules with real transports when the first provider lands.
  return { ok: false, message: `Account code delivery over ${channel} is not configured`, };
}
