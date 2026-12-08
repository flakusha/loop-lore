// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * gemini-cli.ts — the Gemini CLI ACP adapter (operator-requested 2026-12-07).
 *
 * No flavor-specific wire extension is verified, so this adapter reuses the
 * generic ACP engine verbatim: shared `model` select, no quota surface, typed
 * errors. Spawn argv and credentials stay in the profile config; probe a live
 * agent before adding wire overrides.
 */

import { type HarnessAcpAdapter, type HarnessAdapterCommandOptions, } from "./adapter-types";
import { GenericAcpAdapter, type GenericAcpOptions, } from "./generic-acp";

/** Config option id used by the shared generic model select. */
const MODEL_CONFIG_ID = "model";

/** The Gemini CLI adapter: generic ACP wire, no quota override. */
export class GeminiCliAcpAdapter extends GenericAcpAdapter {
  protected readonly modelConfigId = MODEL_CONFIG_ID;

  /**
   * @param options - spawn argv + cwd; the handshake happens lazily on the
   * first adapter call so a missing binary surfaces as a typed probe failure.
   */
  constructor(options: GenericAcpOptions,) {
    super(options,);
  }
}

/**
 * Factory the ProfileRegistry uses for gemini-cli profiles.
 * @param _profile - profile name (unused; argv carries the CLI flags)
 * @param command - the profile spawn argv
 * @returns the gemini-cli adapter.
 */
export function createGeminiCliAdapter(
  _profile: string,
  command: string[],
  options?: HarnessAdapterCommandOptions,
): HarnessAcpAdapter {
  return new GeminiCliAcpAdapter({ command, ...options, },);
}
