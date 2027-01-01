// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Human decision on one parked ACP permission ask. Ownership is re-checked by
 * the server against the authenticated caller (`requireCaller`); 403 is
 * surfaced verbatim by the shared client, never special-cased here.
 */
import { call, type HarnessTargetOptions, } from "./harness-client";
import type { HeadlessResult, } from "./headless";

/**
 * @param options - token/base resolution, permission ask id and decision.
 * @returns the server's decision acknowledgement.
 */
export function decideHarnessPermission(
  options: HarnessTargetOptions & { decision: "approve" | "deny" },
): Promise<HeadlessResult<unknown>> {
  return call(
    `/api/v1/harness/permissions/${encodeURIComponent(options.id,)}/${options.decision}`,
    options,
    "POST",
  );
}
