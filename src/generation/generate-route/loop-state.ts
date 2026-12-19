// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Mutable per-turn state owned by each generation tool-call loop. */

import type { GenerateResponse, } from "../providers/types";
import type { GenerationMessage, } from "../types";

/** Mutable fields both delivery paths reassign across tool rounds. */
export interface ToolLoopState {
  currentMessages: GenerationMessage[];
  finalResponse: GenerateResponse | null;
  allToolResults: GenerationMessage[];
}

/** Fresh tool-loop state for one generation turn. */
export function createToolLoopState(messages: GenerationMessage[],): ToolLoopState {
  return { currentMessages: messages, finalResponse: null, allToolResults: [], };
}
