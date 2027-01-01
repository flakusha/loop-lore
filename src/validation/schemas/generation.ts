// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Request schemas for the generation controller routes.
 *
 * `POST /api/v1/generation/prompt` is the composer's improve/analyze surface.
 * The schema mirrors the contract the handler has always enforced by hand:
 * a non-blank `text`, an optional `mode` (`improve` by default), the seven
 * improve levels, and an optional `chatId`. `level` is only meaningful in
 * improve mode - analyze mode ignores it, so the analyze variant accepts any
 * extra properties (TypeBox allows additional properties by default).
 *
 * `promptBodyError` keeps the handler's legacy error bodies: Elysia's default
 * validation response is a 422 envelope, while this route has always answered
 * invalid bodies with a 400 `{ error, status }` pair. The route error hook and
 * the handler itself both call it, so direct handler callers (unit tests) keep
 * the same behavior as HTTP callers.
 */
import { type Static, Type, } from "@sinclair/typebox";
import type { PromptImproveLevel, } from "../../prompt-improve";

/** Levels accepted by improve mode, in the order used by the error message. */
export const PROMPT_IMPROVE_LEVELS = [
  "spellcheck",
  "wording",
  "expand",
  "strict",
  "creative",
  "style-chat",
  "style-group",
] as const satisfies readonly PromptImproveLevel[];

/** One of the seven improve levels. */
export const PromptImproveLevelSchema = Type.Union(
  PROMPT_IMPROVE_LEVELS.map((level,) => Type.Literal(level,)),
);

/** Required draft text: a string with at least one non-whitespace character. */
const PromptTextSchema = Type.String({ minLength: 1, pattern: "\\S", },);

/** Improve mode (also the default when `mode` is omitted). */
const PromptImproveModeBody = Type.Object({
  mode: Type.Optional(Type.Literal("improve",),),
  level: Type.Optional(PromptImproveLevelSchema,),
  text: PromptTextSchema,
  chatId: Type.Optional(Type.String(),),
},);

/** Analyze mode: `level` is ignored, so any value is tolerated as before. */
const PromptAnalyzeModeBody = Type.Object({
  mode: Type.Literal("analyze",),
  text: PromptTextSchema,
  chatId: Type.Optional(Type.String(),),
},);

/** Body of `POST /api/v1/generation/prompt`. */
export const PromptImproveBody = Type.Union([PromptImproveModeBody, PromptAnalyzeModeBody,],);

/** Inferred body type for `POST /api/v1/generation/prompt`. */
export type PromptImproveBodyT = Static<typeof PromptImproveBody>;

/** Legacy 400 body for an invalid prompt request. */
export interface PromptBodyError {
  error: string;
  status: 400;
}

/**
 * Reproduce the handler's original hand validation (and its exact messages).
 * @param body Parsed request body (or any direct-call input).
 * @returns The 400 body to send, or null when the input is acceptable.
 */
export function promptBodyError(body: unknown,): PromptBodyError | null {
  const req = body as { mode?: unknown; level?: unknown; text?: unknown } | null | undefined;

  if (!req || typeof req.text !== "string" || req.text.trim().length === 0) {
    return { error: "Missing required field: text", status: 400, };
  }

  const mode = req.mode ?? "improve";
  if (mode !== "improve" && mode !== "analyze") {
    return { error: "Invalid mode; expected improve or analyze", status: 400, };
  }

  if (mode === "improve") {
    const level = req.level ?? "wording";
    if (!PROMPT_IMPROVE_LEVELS.includes(level as PromptImproveLevel,)) {
      return {
        error: `Invalid level; expected one of: ${PROMPT_IMPROVE_LEVELS.join(", ",)}`,
        status: 400,
      };
    }
  }

  return null;
}