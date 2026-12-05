// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ACP `auth_required` detection with a fixed, credential-free reason.
 *
 * OpenCode answers a prompt needing `opencode auth login` with
 * `auth_required`; loop-lore advertises no auth capability, so login stays
 * out of band. Wire text is only inspected for a marker, never copied into
 * an error, an API message, or a log line — it may carry credentials.
 */

/** Actionable reason shared by the typed error, API message and logs. */
export const ACP_AUTH_REQUIRED_REASON =
  "the harness needs out-of-band login — sign in with its CLI, then retry (credentials are not collected here)";

/** Wire markers that mean the agent refused the turn for missing login. */
const AUTH_MARKER = /auth_required|authentication required|not authenticated/i;

/**
 * Whether an ACP failure asks for authentication.
 * @param error - caught transport or protocol error
 * @returns true for an auth marker; the raw wire text is never returned.
 */
export function isAcpAuthRequired(error: unknown,): boolean {
  return error instanceof Error && AUTH_MARKER.test(error.message,);
}
