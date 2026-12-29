// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin harness profile CRUD and nonprogramming-ToS ack wrappers behind
 * `lolo harness settings profiles|nonprogramming-ack`. All call existing
 * admin-gated `/api/v1/harness/settings*` routes.
 */
import { call, type HarnessOptions, } from "./harness-client";
import type { HeadlessResult, } from "./headless";

/** Add/edit payload; the route schema requires `action`, `name` and optional `changes`. */
export interface HarnessProfileCrudOptions extends HarnessOptions {
  name: string;
  body: Record<string, unknown>;
}

export function harnessProfileAdd(
  options: HarnessProfileCrudOptions,
): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/settings/profiles", options, "POST", options.body,);
}

export function harnessProfileEdit(
  options: HarnessProfileCrudOptions,
): Promise<HeadlessResult<unknown>> {
  return call(
    `/api/v1/harness/settings/profiles/${encodeURIComponent(options.name,)}`,
    options,
    "PUT",
    options.body,
  );
}

export function harnessProfileDelete(
  options: HarnessOptions & { name: string },
): Promise<HeadlessResult<unknown>> {
  return call(
    `/api/v1/harness/settings/profiles/${encodeURIComponent(options.name,)}`,
    options,
    "DELETE",
  );
}

export interface HarnessNonprogrammingAckOptions extends HarnessOptions {
  profile: string;
  use: string;
  acknowledged: boolean;
}

export function harnessNonprogrammingAck(
  options: HarnessNonprogrammingAckOptions,
): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/settings/nonprogramming-ack", options, "PUT", {
    profile: options.profile,
    use: options.use,
    acknowledged: options.acknowledged,
  },);
}
