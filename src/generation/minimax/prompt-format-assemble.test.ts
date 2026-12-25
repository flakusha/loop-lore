// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure H3 grammar assembly: trimmed sections, m:ss.mmm cuts, mode-specific
 * headings, and validator-gated failures on unorderable shot sequences.
 */
import { describe, expect, test, } from "bun:test";
import { assembleMinimaxPrompt, } from "./prompt-format";

describe("assembleMinimaxPrompt", () => {
  test("assembles a full FL2VA prompt with trims and padded cut stamps", () => {
    const alignment =
      "How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 2) aligns with the 5.00-second mark of the target video.";

    const result = assembleMinimaxPrompt({
      mode: "fl2va",
      shots: [
        { description: "  A cyclist begins.  ", narration: "  Wind rises.  ", camera: " Slow push in. ", startMs: 0, },
        { description: " The umbrella opens.", startMs: 65_432, },
      ],
      style: "  Painted realism.  ",
      soundscape: "  Rain on pavement. ",
      music: "  Ambient pad.  ",
      durationSeconds: 5,
    },);

    expect(result,).toEqual({
      ok: true,
      prompt: [
        alignment,
        "",
        "",
        "",
        "integrated_multimodal_description:",
        "Painted realism.",
        "",
        "[Shot 1] A cyclist begins.",
        "Narration: Wind rises.",
        "Camera: Slow push in.",
        "",
        "[Shot 2] At 01:05.432 — The umbrella opens.",
        "",
        "overall_soundscape:",
        "Rain on pavement.",
        "",
        "non_diegetic_music:",
        "Ambient pad.",
      ].join("\n",),
    },);
  });

  test("omits empty style and defaults missing sections and duration for FL2VA", () => {
    const result = assembleMinimaxPrompt({
      mode: "fl2va",
      shots: [
        { description: "Cut one.", startMs: 0, },
        { description: "Cut two.", startMs: 2_000, },
      ],
    },);

    expect(result,).toEqual({
      ok: true,
      prompt: [
        "How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 2) aligns with the 0.00-second mark of the target video.",
        "",
        "",
        "",
        "integrated_multimodal_description:",
        "[Shot 1] Cut one.",
        "",
        "[Shot 2] At 00:02.000 — Cut two.",
        "",
        "overall_soundscape:",
        "N/A",
        "",
        "non_diegetic_music:",
        "N/A",
      ].join("\n",),
    },);
  });

  test("assembles REF2VA subject definitions, retention, and detailed shots", () => {
    const result = assembleMinimaxPrompt({
      mode: "ref2va",
      shots: [
        { description: " Wide shot of the hangar.", camera: " Static.", startMs: 0, },
        { description: " Close-up of the propeller.", startMs: 1_234, narration: "Engine hum.", },
      ],
      references: ["Picture 1", "Picture 2",],
      style: "ignored in REF mode",
      soundscape: "  Engine drone.  ",
      music: "  ",
      durationSeconds: 4,
    },);

    expect(result,).toEqual({
      ok: true,
      prompt: [
        "subject_definitions:\n<Subject 1> is shown in Picture 1.\n<Subject 2> is shown in Picture 2.",
        "summary:\nWide shot of the hangar.",
        "retention_analysis:\n<Subject 1> (appears in [Shot 1]): fully_preserved\n<Subject 2> (appears in [Shot 1]): fully_preserved",
        "detailed_description:\n[Shot 1] Wide shot of the hangar.\nCamera: Static.\n\n[Shot 2] At 00:01.234 — Close-up of the propeller.\nNarration: Engine hum.",
        "overall_soundscape:\nEngine drone.",
        "non_diegetic_music:\nN/A",
      ].join("\n\n",),
    },);
  });

  test("uses N/A subject sections when REF2VA has no references", () => {
    const result = assembleMinimaxPrompt({
      mode: "ref2va",
      shots: [{ description: "A lone shot.", startMs: 500, },],
    },);

    expect(result.ok,).toBe(true,);
    if (result.ok) {
      expect(result.prompt,).toContain("subject_definitions:\nN/A",);
      expect(result.prompt,).toContain("retention_analysis:\nN/A",);
      expect(result.prompt,).toContain("detailed_description:\n[Shot 1] A lone shot.",);
    }
  });

  test("clamps non-positive and non-finite cut offsets to 00:00.000", () => {
    for (const startMs of [-1, 0, Number.NaN, Number.POSITIVE_INFINITY,]) {
      const result = assembleMinimaxPrompt({
        mode: "fl2va",
        shots: [{ description: "First.", startMs: 0, }, { description: "Second.", startMs, },],
      },);

      expect(result.ok,).toBe(true,);
      if (result.ok) {
        expect(result.prompt,).toContain("[Shot 2] At 00:00.000 — Second.",);
      }
    }
  });

  test("formats second and minute boundaries without rounding up", () => {
    for (const [startMs, stamp,] of [[59_999, "00:59.999",], [60_000, "01:00.000",],] as const) {
      const result = assembleMinimaxPrompt({
        mode: "fl2va",
        shots: [{ description: "First.", startMs: 0, }, { description: "Second.", startMs, },],
      },);

      expect(result.ok,).toBe(true,);
      if (result.ok) {
        expect(result.prompt,).toContain(`[Shot 2] At ${stamp} — Second.`,);
      }
    }
  });

  test("fails validation when FL2VA has no shots", () => {
    const result = assembleMinimaxPrompt({ mode: "fl2va", shots: [], },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.missing,).toContain("shot_1",);
    }
  });

  test("fails validation when later shots are out of chronological order", () => {
    const result = assembleMinimaxPrompt({
      mode: "fl2va",
      shots: [
        { description: "First.", startMs: 0, },
        { description: "Second.", startMs: 3_000, },
        { description: "Third.", startMs: 1_000, },
      ],
    },);

    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.missing,).toContain("shot_order",);
    }
  });

  test("fails validation when two later shots share the same cut offset", () => {
    const result = assembleMinimaxPrompt({
      mode: "fl2va",
      shots: [
        { description: "First.", startMs: 0, },
        { description: "Second.", startMs: 1_000, },
        { description: "Third.", startMs: 1_000, },
      ],
    },);

    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.missing,).toContain("shot_order",);
    }
  });
});
