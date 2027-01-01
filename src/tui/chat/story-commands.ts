// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Client-side TUI commands for the story-orchestration routes:
 * `/story [state|pause|resume|step|escalate]`, `/story-narrate <text>` and
 * `/story-configure [turnStrategy [maxTurns]]`. Dispatched from the chat
 * input before a plain message send, like the branch verbs. The dispatcher
 * and descriptors are exported for the orchestrator to wire into the
 * client-command list (not wired here).
 */
import { safeJsonParse, } from "../../utils";
import { safeParseInt, } from "../../utils/parse-number";
import { type CommandDescriptor, } from "./api";
import {
  configureStory,
  escalateStory,
  injectStoryNarration,
  loadStoryChatDetail,
  loadStoryState,
  pauseStory,
  resumeStory,
  stepStory,
  type StoryConfigDraft,
  type StoryResult,
} from "./story-api";
import type { ChatHost, } from "./types";

/** Client-only commands this module adds to the completion/help strip. */
export const STORY_COMMANDS: CommandDescriptor[] = [
  { name: "story", descriptionKey: "commands.story", },
  { name: "story-narrate", descriptionKey: "commands.storyNarrate", },
  { name: "story-configure", descriptionKey: "commands.storyConfigure", },
];

const STORY_HELP = [
  "Story commands:",
  "  /story            show story state (turn, paused, complete)",
  "  /story pause      pause generation",
  "  /story resume     resume generation",
  "  /story step       run one GM turn",
  "  /story escalate   escalate the latest open turn",
  "  /story-narrate <text>  inject a narration beat",
  "  /story-configure  show the current story configuration",
  "  /story-configure <turnStrategy> [maxTurns]  update strategy/max-turns",
].join("\n",);

/** Render one command result as a system row (or an error line). */
function report<T,>(host: ChatHost, result: StoryResult<T>, format: (data: T,) => string,): void {
  if (!result.ok) {
    host.showError(result.error,);
    return;
  }

  host.addMessage({ id: crypto.randomUUID(), role: "system", content: format(result.data,), },);
}

/** @param value - unknown gm_config threshold value */
function thresholdOr(value: unknown, fallback: number,): number {
  return typeof value === "number" && Number.isFinite(value,) ? value : fallback;
}

/**
 * Seed a full configure draft from a chat detail row (turn_strategy,
 * max_turns, gm_config.qualityThresholds over the documented defaults).
 * The configure route nulls omitted strategy/maxTurns, so the draft must
 * always be seeded complete before any field is overridden.
 * @param detail - chat detail payload
 * @returns the full draft
 */
export function seedStoryConfigDraft(detail: {
  turn_strategy?: string | null;
  max_turns?: number | null;
  gm_config?: string | null;
},): StoryConfigDraft {
  let thresholds: Record<string, unknown> = {};
  if (typeof detail.gm_config === "string" && detail.gm_config !== "") {
    const parsed = safeJsonParse<unknown>(detail.gm_config,);
    const value: unknown = parsed.ok ? parsed.value : null;
    if (value !== null && typeof value === "object" && "qualityThresholds" in value) {
      const raw: unknown = value.qualityThresholds;
      if (raw !== null && typeof raw === "object") { thresholds = raw as Record<string, unknown>; }
    }
  }

  return {
    turnStrategy: detail.turn_strategy ?? "round_robin",
    maxTurns: typeof detail.max_turns === "number" ? detail.max_turns : null,
    qualityThresholds: {
      accept: thresholdOr(thresholds.accept, 70,),
      regenerate: thresholdOr(thresholds.regenerate, 40,),
      escalate: thresholdOr(thresholds.escalate, 40,),
      maxRegenerations: thresholdOr(thresholds.maxRegenerations, 3,),
    },
  };
}

/** One-line summary of a configure draft. */
function draftLine(draft: StoryConfigDraft,): string {
  const t = draft.qualityThresholds;
  return `Strategy: ${draft.turnStrategy}; max turns: ${
    draft.maxTurns ?? "(unset)"
  }; thresholds accept=${t.accept} regenerate=${t.regenerate} escalate=${t.escalate} maxRegenerations=${t.maxRegenerations}.`;
}

/**
 * Handle the story slash verbs. Returns true when the text was one of
 * these commands.
 * @param host - chat widget host (chat id, token, transcript sinks)
 * @param text - trimmed input starting with `/`
 */
export async function dispatchStoryCommand(host: ChatHost, text: string,): Promise<boolean> {
  const parts = text.split(/\s+/,);
  const name = parts[0]?.slice(1,);
  if (name !== "story" && name !== "story-narrate" && name !== "story-configure") { return false; }

  if (!host.chatId) {
    host.showError("No active chat. Create or select a chat first.",);
    return true;
  }

  const base = { chatId: host.chatId, sessionToken: host.sessionToken, };

  if (name === "story-narrate") {
    const narration = text.slice("/story-narrate".length,).trim();
    if (!narration) {
      host.showError("Usage: /story-narrate <text>",);
      return true;
    }

    const result = await injectStoryNarration({ ...base, text: narration, },);
    report(host, result, () => "Narration injected.",);
    return true;
  }

  if (name === "story-configure") {
    const detail = await loadStoryChatDetail(base,);
    if (!detail.ok) {
      host.showError(detail.error,);
      return true;
    }

    const draft = seedStoryConfigDraft(detail.data,);
    const strategy = parts[1];
    if (!strategy) {
      host.addMessage({ id: crypto.randomUUID(), role: "system", content: draftLine(draft,), },);
      return true;
    }

    draft.turnStrategy = strategy;
    const maxTurnsRaw = parts[2];
    if (maxTurnsRaw !== undefined) {
      const parsed = safeParseInt(maxTurnsRaw,);
      if (!parsed.ok || parsed.value < 1) {
        host.showError("Usage: /story-configure <turnStrategy> [maxTurns>=1]",);
        return true;
      }

      draft.maxTurns = parsed.value;
    }

    const result = await configureStory({ ...base, draft, },);
    report(host, result, () => `Story configured. ${draftLine(draft,)}`,);
    return true;
  }

  const action = parts[1] ?? "state";
  if (action === "help") {
    host.addMessage({ id: crypto.randomUUID(), role: "system", content: STORY_HELP, },);
    return true;
  }

  if (action === "pause") {
    report(host, await pauseStory(base,), (data,) => `Story paused: ${data.isPaused}.`,);
    return true;
  }

  if (action === "resume") {
    report(host, await resumeStory(base,), (data,) => `Story resumed: ${data.isPaused}.`,);
    return true;
  }

  if (action === "step") {
    report(host, await stepStory(base,), (data,) => `Turn ${data.turnId} by ${data.actorId ?? "(none)"}.`,);
    return true;
  }

  if (action === "escalate") {
    report(host, await escalateStory(base,), (data,) => `Turn ${data.turnId} escalated (${data.status}).`,);
    return true;
  }

  if (action !== "state") {
    host.showError(`Unknown story action "${action}". Usage: /story [state|pause|resume|step|escalate]`,);
    return true;
  }

  report(
    host,
    await loadStoryState(base,),
    (data,) =>
      `Turn ${data.currentTurn}; ${data.isPaused ? "paused" : "running"}${data.isComplete ? "; complete" : ""}.`,
  );

  return true;
}
