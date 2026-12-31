// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared honkbox endpoint resolution: file config > stored provider > env >
 * enabled auto-start config.
 */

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

/** Default loopback port for `honkbox serve` when auto-start omits it. */
const DEFAULT_HONKBOX_PORT = 9010;

/** Non-secret endpoint used for the probe and dispatch. */
export interface HonkboxEndpoint {
  readonly baseUrl: string;
  readonly apiKey?: string;
}

/** @param apiKey - optional bearer credential
 * @returns the endpoint shape with the key property present only when set
 */
function endpoint(baseUrl: string, apiKey?: string,): HonkboxEndpoint {
  return { baseUrl, ...(apiKey ? { apiKey, } : {}), };
}

/**
 * Resolve from sources that need no database: file config > env > autoStart.
 * @param config - server config
 * @returns the endpoint, or undefined when none of those sources is set
 */
export function resolveHonkboxEndpointSync(config?: Config,): HonkboxEndpoint | undefined {
  const fromFile = config?.generation?.providers?.openaiCompatible?.find(
    (provider,) => provider.name === HONKBOX_PROVIDER_NAME,
  );

  if (fromFile?.baseUrl) {
    return endpoint(fromFile.baseUrl, fromFile.apiKey,);
  }

  const envBaseUrl = process.env.HONKBOX_BASE_URL?.trim();
  if (envBaseUrl) {
    return endpoint(envBaseUrl, process.env.HONKBOX_API_KEY,);
  }

  const autoStart = config?.generation?.autoStart?.honkbox;
  if (autoStart?.enabled) {
    const port = autoStart.port ?? DEFAULT_HONKBOX_PORT;
    return endpoint(`http://127.0.0.1:${port}/v1`, autoStart.apiKey,);
  }

  return undefined;
}

/** @param opts - server config and database
 * @returns the configured endpoint, or undefined when none is set
 */
export async function resolveHonkboxEndpoint(opts: {
  readonly config?: Config;
  readonly database: Kysely<DB>;
},): Promise<HonkboxEndpoint | undefined> {
  const fromFile = opts.config?.generation?.providers?.openaiCompatible?.find(
    (provider,) => provider.name === HONKBOX_PROVIDER_NAME,
  );

  if (fromFile?.baseUrl) {
    return endpoint(fromFile.baseUrl, fromFile.apiKey,);
  }

  const stored = (await listServerProviders(opts.database,)).find(
    (provider,) => provider.name === HONKBOX_PROVIDER_NAME,
  );

  if (stored?.baseUrl) {
    const apiKey = await getConfigValue(opts.database, serverProviderSecretKey(HONKBOX_PROVIDER_NAME,),);
    return endpoint(stored.baseUrl, apiKey,);
  }

  return resolveHonkboxEndpointSync(opts.config,);
}
