// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Honkbox endpoint resolution for video settle, split from
 * video-gen-settle.ts to keep the settle continuation under the file-size
 * gate; behavior unchanged.
 */
import { loadConfig, } from "../config/load";
import { getDatabase, } from "../db/index";
import {
  type HonkboxEndpoint,
  resolveHonkboxEndpoint,
} from "../integrations/honkbox/endpoint";

/**
 * Honkbox endpoint for video settle: config-file first (stored provider
 * second) via the shared resolver, env as fallback. Resolver failures
 * (e.g. no database in a test process) degrade to the env read.
 * @param opts - injectable config + database; omitted reads the globals
 * @returns the resolved endpoint, or undefined when none is configured
 */
export async function honkboxEndpointForVideo(
  opts?: Parameters<typeof resolveHonkboxEndpoint>[0],
): Promise<HonkboxEndpoint | undefined> {
  try {
    const resolved = await resolveHonkboxEndpoint(
      opts ?? { config: loadConfig(), database: getDatabase(), },
    );

    if (resolved) { return resolved; }
  } catch {
    // fall through to the env read below
  }

  const baseUrl = process.env.HONKBOX_BASE_URL;
  if (!baseUrl) { return undefined; }
  return { baseUrl, apiKey: process.env.HONKBOX_API_KEY, };
}
