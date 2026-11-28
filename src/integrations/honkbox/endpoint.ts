// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Shared honkbox endpoint resolution: file config first, stored provider second. */

import type { Kysely, } from "kysely";
import { getConfigValue, } from "../../admin/config";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import {
  listServerProviders,
  serverProviderSecretKey,
} from "../../generation/providers/server-provider-store";

/** Provider instance name that carries the honkbox endpoint. */
export const HONKBOX_PROVIDER_NAME = "honkbox";

/** Non-secret endpoint used for the probe and dispatch. */
export interface HonkboxEndpoint {
  readonly baseUrl: string;
  readonly apiKey?: string;
}

/** @param opts - server config and database
 * @returns the configured endpoint, or undefined when none is set
 */
export async function resolveHonkboxEndpoint(opts: {
  readonly config: Config;
  readonly database: Kysely<DB>;
},): Promise<HonkboxEndpoint | undefined> {
  const fromFile = opts.config.generation?.providers?.openaiCompatible?.find(
    (provider,) => provider.name === HONKBOX_PROVIDER_NAME,
  );

  if (fromFile?.baseUrl) {
    return {
      baseUrl: fromFile.baseUrl,
      ...(fromFile.apiKey ? { apiKey: fromFile.apiKey, } : {}),
    };
  }

  const stored = (await listServerProviders(opts.database,)).find(
    (provider,) => provider.name === HONKBOX_PROVIDER_NAME,
  );

  if (!stored?.baseUrl) { return undefined; }
  const apiKey = await getConfigValue(opts.database, serverProviderSecretKey(HONKBOX_PROVIDER_NAME,),);
  return {
    baseUrl: stored.baseUrl,
    ...(apiKey ? { apiKey, } : {}),
  };
}
