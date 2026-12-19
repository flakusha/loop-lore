// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Fail-closed compatibility check for an explicitly requested model id.
 *
 * OpenCode Zen free ids are `opencode/<id>` and work only through the
 * `opencode` ACP flavor. Other flavors rewrite, reject or (for openclaw)
 * silently ignore a foreign id, so an explicit pin is admitted only when the
 * target flavor's `session/new` advertised it. Pure: no process, no network.
 */
import type { HarnessFlavor, } from "../../config/schema/harness";

/** Why an explicit model pin was refused. */
export type HarnessModelGateCode = "model_flavor_mismatch" | "model_not_advertised";

/** Input for {@link checkHarnessModelPin}. */
export interface HarnessModelGateInput {
  /** Explicit `provider/id` pin from the caller. */
  model: string;
  /** Flavor of the profile the pin would run on. */
  flavor: HarnessFlavor;
  /** Core-facing ids the flavor advertised at `session/new`. */
  advertisedModelIds: readonly string[];
}

/** Outcome of {@link checkHarnessModelPin}. */
export type HarnessModelGateResult =
  | { ok: true }
  | { ok: false; code: HarnessModelGateCode; reason: string };

/** Prefix OpenCode uses for its client-restricted free ids. */
const OPENCODE_PREFIX = "opencode/";

/**
 * Check one explicit pin before a turn spawns or sets the model. An empty
 * advertised list means the flavor has no model surface (openclaw), where the
 * existing no-op semantics are preserved.
 * @param input - pin, target flavor, and the flavor's advertised ids
 * @returns ok, or a reason naming the pin and the expected surface.
 */
export function checkHarnessModelPin(input: HarnessModelGateInput,): HarnessModelGateResult {
  if (input.model.startsWith(OPENCODE_PREFIX,) && input.flavor !== "opencode") {
    return {
      ok: false,
      code: "model_flavor_mismatch",
      reason: `model "${input.model}" is an opencode Zen id; use a ${input.flavor} model or an opencode profile`,
    };
  }

  if (input.advertisedModelIds.length > 0 && !input.advertisedModelIds.includes(input.model,)) {
    return {
      ok: false,
      code: "model_not_advertised",
      reason: `model "${input.model}" was not advertised by the ${input.flavor} session/new`,
    };
  }

  return { ok: true, };
}
