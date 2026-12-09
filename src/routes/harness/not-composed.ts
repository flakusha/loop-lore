// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared 503 payloads for the harness surface: the ACP integration is not
 * composed (disabled or not booted), so the route is inert rather than
 * auto-anything. Every harness route answers the same body, so it lives here
 * once instead of being re-declared per route file.
 */
import { ErrorCode, HttpStatus, } from "../http-utils";

/** Error when the harness runtime (and with it every runtime-backed route) is not composed. */
export const NOT_COMPOSED = {
  message: "harness runtime not composed — the ACP integration is disabled or not booted",
  status: HttpStatus.ServiceUnavailable,
  code: ErrorCode.ServiceUnavailable,
} as const;

/** Error when the harness queue is not composed (integration disabled / not booted). */
export const QUEUE_NOT_COMPOSED = {
  message: "harness queue not composed — the ACP integration is disabled or not booted",
  status: HttpStatus.ServiceUnavailable,
  code: ErrorCode.ServiceUnavailable,
} as const;
