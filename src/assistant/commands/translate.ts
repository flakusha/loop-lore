// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /translate command — translate text to a target language.
 *
 * Registers the "translate" and "tl" command aliases. Routes to the LLM
 * translation pipeline when a `complete` injection is supplied; otherwise
 * returns the local heuristic fallback with a system note.
 * @module assistant/commands/translate
 */

import { t, } from "elysia";
import { resolveProvider, } from "../../generation/providers/registry";
import type { GenerateRequest, } from "../../generation/providers/types";
import { resolveTranslatorRole, } from "../../generation/translator-role";
import { isWellFormedBcp47, normalizeBcp47Tag, } from "../../i18n/bcp47";
import { getLogger, } from "../../logger";
import { msg, sys, } from "./i18n/system-message";
import {
  type CommandContext,
  type CommandResult,
  registerCommand,
  type SystemMessageParam,
} from "./registry";

/**
 * /translate valves: explicit target language override. The dispatcher
 * validates named args against this schema; without `--lang`/`--to` the
 * positional forms (`<text> to <lang>`, `<lang> <text>`) still parse.
 */
const TRANSLATE_VALVES = t.Object({
  lang: t.Optional(t.String({ description: "Target language code", },),),
  to: t.Optional(t.String({ description: "Alias of --lang", },),),
},);

/** Known language identifiers with display names. */
const LANGUAGES: Record<string, string> = {
  en: "English",
  es: "Spanish",
  fr: "French",
  de: "German",
  ja: "Japanese",
  ko: "Korean",
  zh: "Chinese (Simplified)",
  pt: "Portuguese",
  ru: "Russian",
  ar: "Arabic",
};

/** Localized language names for the reply, keyed by the catalog code. */
const LANGUAGE_NAME_KEYS: Record<string, string> = {
  en: "assistant.translate.langEn",
  es: "assistant.translate.langEs",
  fr: "assistant.translate.langFr",
  de: "assistant.translate.langDe",
  ja: "assistant.translate.langJa",
  ko: "assistant.translate.langKo",
  zh: "assistant.translate.langZh",
  pt: "assistant.translate.langPt",
  ru: "assistant.translate.langRu",
  ar: "assistant.translate.langAr",
};

/** Display-name lookup (french to fr) for the positional to-form. */
const LANG_BY_NAME: Record<string, string> = Object.fromEntries(
  Object.entries(LANGUAGES,).map(([code, name,],) => [name.toLowerCase(), code,]),
);

/** Deps shape for /translate — matches `runCreateGeneration`'s `complete` signature. */
export interface TranslateDeps {
  complete?: (req: GenerateRequest,) => Promise<{ content: string }>;
  model?: string;
}

/**
 * Positional `<text> to <lang>` parse. Scans for the LAST standalone `to`
 * token and accepts it only when the following word is a language (catalog
 * code or well-formed BCP-47), so plain prose containing ` to ` never
 * hijacks the language slot.
 * @param words positional words
 * @returns parsed split, or null when no valid `… to <lang>` tail exists
 */
function parseTextToLang(
  words: string[],
): { text: string; targetLang: string } | null {
  let toIndex = words.lastIndexOf("to",);
  while (toIndex !== -1) {
    if (toIndex + 1 >= words.length) { return null; }

    const candidate = (words[toIndex + 1] ?? "").toLowerCase();
    const isLang = candidate !== "" &&
      (LANGUAGES[candidate] !== undefined || LANG_BY_NAME[candidate] !== undefined ||
        isWellFormedBcp47(candidate,));

    if (isLang) { break; }

    // Prose ` to X ` — keep scanning left for an earlier ` to <lang> `.
    toIndex = words.lastIndexOf("to", toIndex - 1,);
  }

  if (toIndex === -1) { return null; }

  const candidate = (words[toIndex + 1] ?? "").toLowerCase();
  const text = words.slice(0, toIndex,).join(" ",);
  if (text === "") { return null; }

  return { text, targetLang: LANG_BY_NAME[candidate] ?? normalizeBcp47Tag(candidate,) ?? candidate, };
}

/**
 * Core `/translate` logic. Extractable so tests can inject a stub `complete`
 * without going through the registered handler.
 * @param args
 * @param _ctx
 * @param deps
 * @returns void
 */
export async function runTranslate(
  args: string[],
  ctx: CommandContext,
  deps: TranslateDeps,
): Promise<CommandResult> {
  const words = ctx.positionalArgs ?? args;
  if (words.length === 0 && (ctx.namedArgs?.lang === undefined && ctx.namedArgs?.to === undefined)) {
    return sys("assistant.translate.usage",);
  }

  let text: string;
  let targetLang: string;

  const parsedToLang = parseTextToLang(words,);

  // Named override first: /translate --lang es Hola
  const namedLang = ctx.namedArgs?.lang ?? ctx.namedArgs?.to;
  if (typeof namedLang === "string" && namedLang !== "") {
    text = words.join(" ",);
    targetLang = namedLang.toLowerCase();
  } else if (parsedToLang !== null) {
    // Parse: /translate <text> to <lang> — the LAST standalone `to` whose
    // following token is a language, so prose that merely contains ` to `
    // ("How to bake bread") cannot steal the language slot; anything else
    // falls through to the `<lang> <text>` branches.
    text = parsedToLang.text;
    targetLang = parsedToLang.targetLang;
  } else if (LANGUAGES[(words[0] ?? "").toLowerCase()] || isWellFormedBcp47(words[0] ?? "",)) {
    // Parse: /translate <lang> <text> — catalog codes AND free-form BCP-47
    // tags (translation locales are not limited to the 10 catalog codes).
    targetLang = normalizeBcp47Tag(words[0] ?? "",) ?? (words[0] ?? "").toLowerCase();
    text = words.slice(1,).join(" ",);
  } else {
    // Last arg might be a language code
    const last = words[words.length - 1] ?? "";
    if (LANGUAGES[last.toLowerCase()] || isWellFormedBcp47(last,)) {
      targetLang = normalizeBcp47Tag(last,) ?? last.toLowerCase();
      text = words.slice(0, -1,).join(" ",);
    } else {
      return sys("assistant.translate.unparsable", { languages: Object.keys(LANGUAGES,).join(", ",), },);
    }
  }

  if (!text) {
    return sys("assistant.translate.noText",);
  }

  const langName = LANGUAGES[targetLang] ?? targetLang;
  const langKey = LANGUAGE_NAME_KEYS[targetLang];
  // The system prompt keeps the English name; the reply names the language in
  // the requester's locale.
  const language: SystemMessageParam = langKey === undefined ? langName : msg(langKey,);
  const systemPrompt = `Translate the following text into ${langName}. Output ONLY the translated text.`;

  if (deps.complete) {
    try {
      const result = await deps.complete({
        model: deps.model ?? "",
        messages: [
          { role: "system", content: systemPrompt, },
          { role: "user", content: text, },
        ],
        params: { maxTokens: 512, temperature: 0.7, },
      },);

      const translated = result.content.trim();
      if (translated) {
        return sys("assistant.translate.result", { language, translated, original: text, note: "", }, {
          actionPayload: {
            original: text,
            translated,
            targetLang,
          },
        },);
      }
    } catch {
      // Fall through to local heuristic
    }
  }

  // Local heuristic fallback: identity with system note.
  const translated = text;
  return sys("assistant.translate.result", {
    language,
    translated,
    original: text,
    note: msg("assistant.dispatch.fallbackNote",),
  }, {
    actionPayload: {
      original: text,
      translated,
      targetLang,
      fallback: true,
    },
  },);
}

/**
 * Registered handler shared by `/translate` and its `/tl` alias.
 *
 * Resolves the `translator` role (falling back to the general model when
 * unset). A translator pointing at an unregistered provider degrades to the
 * heuristic path rather than silently translating on some other model.
 * @param args
 * @param ctx
 * @returns {Promise<CommandResult>}
 */
async function runTranslateCommand(args: string[], ctx: CommandContext,): Promise<CommandResult> {
  const { config, db, } = ctx;
  if (!db || !config) {
    return runTranslate(args, ctx, { complete: async () => ({ content: "", }), },);
  }

  try {
    const role = await resolveTranslatorRole(config, db,);
    const resolved = await resolveProvider({
      config,
      userId: ctx.userId,
      db,
      provider: role.provider,
      model: role.model,
    },);

    return runTranslate(args, ctx, {
      complete: (req,) => resolved.provider.complete(req,),
      model: resolved.resolvedModel,
    },);
  } catch (error) {
    // A translator role naming an unregistered provider must not silently
    // translate on some other model — degrade, but say why.
    getLogger()
      .child({ module: "translate", },)
      .warn("Translator provider unavailable — falling back to local heuristics", {
        error: error instanceof Error ? error.message : String(error,),
      },);

    return runTranslate(args, ctx, {},);
  }
}

/**
 * Translate command registration.
 * @returns void
 */
registerCommand("translate", runTranslateCommand, { capabilities: ["network",], valves: TRANSLATE_VALVES, },);

/** Alias: /tl → /translate */
registerCommand("tl", runTranslateCommand, { capabilities: ["network",], valves: TRANSLATE_VALVES, },);

export { LANGUAGES, };
