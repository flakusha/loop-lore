// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Translatable command system messages.
 *
 * Handlers build their chat-facing text from catalog keys
 * (`assistant.<command>.<case>`, one quoted key per message case) instead of
 * English literals. `sys()` resolves the key against the en catalog, so
 * `CommandResult.systemMessage` stays an English string — the contract for
 * handlers, tests, the pipe hand-off and the audit hash — while carrying the
 * descriptor the dispatch seam re-renders in the requester's locale before the
 * row is persisted. Params interpolate as `{name}`; a nested message (or a
 * list of them, newline-joined) renders recursively, so a multi-line output
 * translates per line.
 */

import type { TranslatorFn, } from "../../../i18n/types";
import { createI18nContext, } from "../../../middleware/i18n";
import type {
  CommandResult,
  SystemMessageDescriptor,
  SystemMessageParam,
} from "../registry";

/** Result fields a handler may set beside the message (`action`, `actionPayload`, `pipe`, `untrusted`). */
export type SystemMessageExtras = Omit<CommandResult, "handled" | "systemMessage" | "systemMessageKey">;

let english: TranslatorFn | undefined;

/** @returns the en translator (the locale loader caches the catalog; created on first use) */
function en(): TranslatorFn {
  english ??= createI18nContext("en",).t;
  return english;
}

/**
 * Build a message descriptor: a catalog key plus its interpolation params.
 * @param key - quoted `assistant.<command>.<case>` catalog key
 * @param params - values interpolated as `{name}`
 */
export function msg(
  key: string,
  params?: Readonly<Record<string, SystemMessageParam>>,
): SystemMessageDescriptor {
  return params === undefined ? { key, } : { key, params, };
}

/**
 * Render a descriptor with `t`: nested messages render first, a list joins
 * its rendered items with newlines, then the template interpolates.
 * @param message - the descriptor
 * @param t - translator for the target locale
 * @returns the rendered text (the raw key when the catalog lacks it)
 */
export function renderMessage(message: SystemMessageDescriptor, t: TranslatorFn,): string {
  const { key, params, } = message;
  if (params === undefined) { return t(key,); }

  const values: Record<string, string | number> = {};
  for (const [name, value,] of Object.entries(params,)) {
    values[name] = renderParam(value, t,);
  }

  return t(key, values,);
}

/** `Array.isArray` alone does not narrow a readonly array out of the param union. */
function isList(value: SystemMessageParam,): value is readonly SystemMessageParam[] {
  return Array.isArray(value,);
}

/** @returns a primitive as-is, a list newline-joined, a nested message rendered */
function renderParam(value: SystemMessageParam, t: TranslatorFn,): string | number {
  if (typeof value === "string" || typeof value === "number") { return value; }
  if (isList(value,)) {
    return value.map((item,) => String(renderParam(item, t,),)).join("\n",);
  }

  return renderMessage(value, t,);
}

/**
 * Build a handled result whose system message comes from a catalog key.
 * @param key - quoted `assistant.<command>.<case>` catalog key
 * @param params - values interpolated as `{name}`
 * @param extra - result fields beside the message (action, payload, pipe, untrusted)
 * @returns `handled: true`, the English `systemMessage`, and its `systemMessageKey`
 */
export function sys(
  key: string,
  params?: Readonly<Record<string, SystemMessageParam>>,
  extra?: SystemMessageExtras,
): CommandResult;
/** Same, from a descriptor built earlier (a composed or exported message). */
export function sys(message: SystemMessageDescriptor, extra?: SystemMessageExtras,): CommandResult;
export function sys(
  keyOrMessage: string | SystemMessageDescriptor,
  params?: Readonly<Record<string, SystemMessageParam>> | SystemMessageExtras,
  extra?: SystemMessageExtras,
): CommandResult {
  const message = typeof keyOrMessage === "string"
    ? msg(keyOrMessage, params as Readonly<Record<string, SystemMessageParam>> | undefined,)
    : keyOrMessage;

  const extras = (typeof keyOrMessage === "string" ? extra : params) as SystemMessageExtras | undefined;
  return {
    handled: true,
    ...extras,
    systemMessage: renderMessage(message, en(),),
    systemMessageKey: message,
  };
}
