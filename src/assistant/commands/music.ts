// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /music — Generate music or link an external music source.
 *
 * If a URL is provided (YouTube, Spotify, SoundCloud), the frontend stores the
 * link through POST /api/v1/chats/:id/music-links (the chat's music-links
 * panel lists it) — no server download.
 * If a text prompt is provided, the frontend dispatches
 * POST /api/v1/generation/audio.
 */

import { t, } from "elysia";
import { resolveAudioProfile, resolveTemplate, } from "../../generation/audio-prompt-templates";
import { EXTERNAL_MUSIC_PATTERNS, } from "../../regex/music-urls";
import { type CommandContext, type CommandResult, registerCommand, } from "./registry";
import { resolveAudioCommandAvailability, } from "./sfx";

/**
 * /music valves: structured music attributes. The dispatcher validates named
 * args against this schema; the free text stays the mood/theme.
 */
const MUSIC_VALVES = t.Object({
  genre: t.Optional(t.String({ description: "Music genre, e.g. fantasy orchestral", },),),
  mood: t.Optional(t.String({ description: "Scene mood, e.g. epic battle", },),),
  instrumentation: t.Optional(t.String({ description: "Instruments, e.g. drums, brass", },),),
},);

/**
 * Shape a music prompt through the music profile template.
 * The free text fills `mood` unless a mood valve overrides it; absent
 * genre/instrumentation drop their sentence instead of rendering blanks.
 * @param prompt - free text from the command line
 * @param named - valve-resolved named args
 * @returns the shaped prompt, or `prompt` when no valve was given
 */
function shapeMusicPrompt(prompt: string, named: CommandContext["namedArgs"],): string {
  const text = (value: unknown,): string => typeof value === "string" ? value.trim() : "";
  const genre = text(named?.genre,);
  const instrumentation = text(named?.instrumentation,);
  const mood = text(named?.mood,) || prompt;
  if (!genre && !instrumentation && !text(named?.mood,)) { return prompt; }

  // riffusion is the natural-language music family; JSON/SSML formats are
  // provider-side concerns and irrelevant to the dispatched prompt string.
  let { template, } = resolveAudioProfile("music", "balanced", { profileId: "riffusion", },);
  if (!genre) { template = template.replace("Music: {{genre}}. ", "",); }
  if (!instrumentation) { template = template.replace(" Instrumentation: {{instrumentation}}.", "",); }
  return resolveTemplate(template, { genre, mood, instrumentation, },);
}

registerCommand("music", (args, ctx,): CommandResult => {
  const prompt = args.join(" ",).trim();

  if (!prompt) {
    return {
      systemMessage: "Usage: /music <prompt> — generate music or link external source.\n" +
        "External: /music https://youtube.com/watch?v=...\n" +
        "Generated: /music Epic battle theme with orchestral instruments",
      handled: true,
    };
  }

  // Check if the prompt is a URL to an external music service
  const isExternalUrl = EXTERNAL_MUSIC_PATTERNS.some((pattern,) => pattern.test(prompt,));

  if (isExternalUrl) {
    // Store the link — the frontend posts it to the chat's music-links API.
    return {
      action: "link-music",
      actionPayload: { url: prompt, source: "external", },
      handled: true,
    };
  }

  // Delegate to frontend action dispatch — the route owns the generation.
  return {
    action: "generate-music",
    actionPayload: { prompt: shapeMusicPrompt(prompt, ctx.namedArgs,), seconds: 30, },
    handled: true,
  };
}, { available: resolveAudioCommandAvailability(), capabilities: ["write-asset", "network",], valves: MUSIC_VALVES, },);
