// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Mood Hook — Detects mood shifts in content and fires mood delta events.
 *
 * Uses whole-word keyword matching (positive / negative / neutral word lists)
 * to score content mood, scales the delta by indicator count and dominance
 * ratio, and emits mood-shift events that downstream systems (mood UI,
 * post-store persistence) can react to. LLM-based classification is planned
 * (see TASK-aux-mood-classification.md).
 *
 * Context-aware: skips detection for `privacyLevel === "private"` and
 * amplifies mood delta for NSFW-rated actors (NSFW content tends to carry
 * stronger emotional valence).
 */

import { ContentRating, } from "../../db/enums";
import { getLogger, } from "../../logger";
import { isNsfwRating, } from "../../middleware/nsfw-gate/constants";
import { tokenizeContent, } from "./_tokenize";
import type { HookContext, HookEventType, HookHandler, HookResult, } from "./types";

/** */
export class MoodHook implements HookHandler {
  readonly name = "mood";
  readonly eventTypes: HookEventType[] = ["mood_shift",];

  /**
   * @param content
   * @param context
   * @returns False for private conversations or content too short to carry indicators.
   */
  async canHandle(content: string, context: HookContext,): Promise<boolean> {
    // Private content opt-out: skip mood detection entirely so private
    // conversations are never analyzed for mood shifts.
    if (context.privacyLevel === "private") { return false; }
    return content.length > 10;
  }

  /**
   * @param content
   * @param context
   * @returns A mood_shift event carrying the dominant mood, delta, intensity, and dominance ratio.
   */
  async execute(content: string, context: HookContext,): Promise<HookResult> {
    const log = getLogger();
    log.debug("mood-hook: analyzing content for mood shifts", {
      contentLength: content.length,
      privacyLevel: context.privacyLevel,
    },);

    const moodIndicators = this.detectMoodIndicators(content,);
    if (moodIndicators.length === 0) {
      return { handled: false, eventType: "mood_shift", };
    }

    const dominantMood = this.determineDominantMood(moodIndicators,);
    const dominanceRatio = this.dominanceRatio(moodIndicators, dominantMood,);
    const intensity = Math.min(1 + Math.log2(moodIndicators.length,), 2.5,);
    const baseDelta = this.calculateMoodDelta({ mood: dominantMood, dominanceRatio, intensity, },);

    // NSFW-rated actors: content carries stronger emotional valence, so
    // amplify the mood delta. Non-NSFW (SFW) actors use the base delta.
    const isNsfwActor = context.actorContentRating !== undefined &&
      isNsfwRating(context.actorContentRating as ContentRating,);

    const delta = isNsfwActor ? Math.round(baseDelta * 1.5,) : baseDelta;

    log.info("mood-hook: detected mood shift", {
      dominantMood,
      delta,
      dominanceRatio,
      intensity,
      isNsfwActor,
      actorId: context.actorId,
      chatId: context.chatId,
    },);

    return {
      handled: true,
      eventType: "mood_shift",
      data: {
        dominantMood,
        delta,
        dominanceRatio,
        intensity,
        indicators: moodIndicators,
        actorId: context.actorId,
        chatId: context.chatId,
      },
    };
  }

  /**
   * @param content
   */
  private detectMoodIndicators(content: string,): string[] {
    const indicators: string[] = [];
    const tokens = new Set(tokenizeContent(content,),);

    const positiveWords = [
      "happy",
      "joy",
      "delighted",
      "ecstatic",
      "pleased",
      "grateful",
      "thankful",
      "excited",
      "cheerful",
      "glad",
    ];

    const negativeWords = [
      "sad",
      "angry",
      "frustrated",
      "disappointed",
      "upset",
      "miserable",
      "depressed",
      "anxious",
      "worried",
      "fearful",
    ];

    const neutralWords = ["calm", "neutral", "indifferent", "bored", "tired", "exhausted", "relaxed", "peaceful",];

    for (const word of positiveWords) {
      if (tokens.has(word,)) { indicators.push(`positive:${word}`,); }
    }

    for (const word of negativeWords) {
      if (tokens.has(word,)) { indicators.push(`negative:${word}`,); }
    }

    for (const word of neutralWords) {
      if (tokens.has(word,)) { indicators.push(`neutral:${word}`,); }
    }

    return indicators;
  }

  /**
   * @param indicators
   */
  private determineDominantMood(indicators: string[],): string {
    let positive = 0;
    for (const i of indicators) { if (i.startsWith("positive:",)) { positive += 1; } }
    let negative = 0;
    for (const i of indicators) { if (i.startsWith("negative:",)) { negative += 1; } }
    let neutral = 0;
    for (const i of indicators) { if (i.startsWith("neutral:",)) { neutral += 1; } }

    if (positive >= negative && positive >= neutral) { return "positive"; }
    if (negative >= positive && negative >= neutral) { return "negative"; }
    return "neutral";
  }

  /**
   * Share of indicators backing the dominant mood; ties count as less certain.
   * @param indicators
   * @param dominantMood
   */
  private dominanceRatio(indicators: string[], dominantMood: string,): number {
    if (indicators.length === 0) { return 0; }
    const prefix = `${dominantMood}:`;
    const dominant = indicators.filter((i,) => i.startsWith(prefix,)).length;
    return dominant / indicators.length;
  }

  /**
   * Scale delta by indicator count (diminishing log2 returns) and dominance
   * confidence, so a single weak cue stays small while a stacked or lopsided
   * signal lands harder.
   * @param opts
   * @param opts.mood
   * @param opts.dominanceRatio
   * @param opts.intensity
   */
  private calculateMoodDelta(opts: { mood: string; dominanceRatio: number; intensity: number },): number {
    if (opts.mood === "neutral") { return 0; }
    const base = opts.mood === "positive" ? 3 : -3;
    const confidence = 0.5 + 0.5 * opts.dominanceRatio;
    return Math.round(base * opts.intensity * confidence,);
  }
}
