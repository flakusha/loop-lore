// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure validator + workflow-mode mapper for MiniMax FL/REF prompt format.
 * No I/O and no stubs: shipped literal shapes and their malformed variants.
 */
import { describe, expect, it, } from "bun:test";
import { existsSync, } from "node:fs";
import {
  assembleMinimaxPrompt,
  minimaxModeForWorkflow,
  validateMinimaxPrompt,
} from "./prompt-format";

const FL2VA_LITERAL =
  `integrated_multimodal_description: [Shot 1] Cinematic, a wide-angle shot frames a cyclist. The camera pushes in slowly. [Shot 2] At 00:02.100, the camera cuts to a medium shot. [Shot 3] At 00:03.600, the camera cuts to a wide tracking shot.

overall_soundscape: Distant traffic and a rhythmic series of heavy footsteps.

non_diegetic_music: Electronic bass music at a fast tempo.`;

const REF2VA_LITERAL = `subject_definitions:
<Subject 1> is the plane in <Picture 1>: a yellow propeller plane climbing vertically.
<Subject 2> is the setting in <Picture 1>: a towering cumulus cloud.
summary:
[reference generation] A five-second cinematic aviation film.
retention_analysis:
<Subject 1> (appears in [Shot 1], [Shot 2]): fully_preserved - the yellow plane is retained.
<Subject 2> (appears in [Shot 1], [Shot 2]): fully_preserved - the dark sky is retained.
detailed_description:
[Shot 1] A wide shot matches <Picture 1>: <Subject 1> climbs straight up.
[Shot 2] At 00:02.000, the shot cuts to a close-up of the propeller.
overall_soundscape:
Straining engine, wind, a sudden silence at the stall.
non_diegetic_music:
Tense rising strings.`;

const ALIGNED_FL2VA =
  `How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 3) aligns with the 5.00-second mark of the target video.

integrated_multimodal_description: [Shot 1] A cyclist begins in the pose of Picture 1. [Shot 2] At 00:02.000, the umbrella opens. [Shot 3] At 00:05.000, the cyclist settles into Picture 2.

overall_soundscape: Rain on pavement and a metallic click.

non_diegetic_music: N/A`;

describe("validateMinimaxPrompt", () => {
  it("rejects an unaligned FL2VA literal: the alignment line is mandatory", () => {
    expect(validateMinimaxPrompt(FL2VA_LITERAL, "fl2va",).missing,).toContain("alignment_line",);
  });

  it("accepts the shipped REF2VA literal shape with reference labels", () => {
    expect(validateMinimaxPrompt(REF2VA_LITERAL, "ref2va", { references: ["<Subject 1>",], },),).toEqual({
      ok: true,
      missing: [],
    },);
  });

  it("accepts the FL2VA alignment line with endpoint references", () => {
    const result = validateMinimaxPrompt(ALIGNED_FL2VA, "fl2va", {
      references: ["<Picture 1>", "<Picture 2>",],
    },);

    expect(result.ok,).toBe(true,);
  });

  it("accepts an alignment line even when no references were supplied", () => {
    expect(validateMinimaxPrompt(ALIGNED_FL2VA, "fl2va",).ok,).toBe(true,);
  });

  it("requires the alignment line for every FL2VA candidate", () => {
    const result = validateMinimaxPrompt(FL2VA_LITERAL, "fl2va",);
    expect(result.ok,).toBe(false,);
    expect(result.missing,).toContain("alignment_line",);
  });

  it("rejects plain prose", () => {
    const result = validateMinimaxPrompt("A red car drives down a rainy street at night.", "fl2va",);
    expect(result.ok,).toBe(false,);
    expect(result.missing,).toEqual(
      expect.arrayContaining([
        "integrated_multimodal_description:",
        "overall_soundscape:",
        "non_diegetic_music:",
        "wrapper_text",
        "shot_1",
      ],),
    );
  });

  it("rejects a missing heading", () => {
    const text = FL2VA_LITERAL.replace(/\n\nnon_diegetic_music:[\s\S]*$/, "",);
    expect(validateMinimaxPrompt(text, "fl2va",).missing,).toContain("non_diegetic_music:",);
  });

  it("rejects a timestamp on the first shot", () => {
    const text = FL2VA_LITERAL.replace("[Shot 1]", "[Shot 1] At 00:00.500",);
    expect(validateMinimaxPrompt(text, "fl2va",).missing,).toContain("shot_1_timestamp",);
  });

  it("rejects non-increasing cut times", () => {
    const text = FL2VA_LITERAL.replace("At 00:03.600", "At 00:01.000",);
    expect(validateMinimaxPrompt(text, "fl2va",).missing,).toContain("shot_order",);
  });

  it("rejects code fences", () => {
    const fence = "`".repeat(3,);
    const result = validateMinimaxPrompt(`${fence}text\n${FL2VA_LITERAL}\n${fence}`, "fl2va",);
    expect(result.missing,).toContain("no_code_fences",);
  });

  it("rejects residual placeholders", () => {
    const text = FL2VA_LITERAL.replace("Cinematic", "{{prompt}} Cinematic",);
    expect(validateMinimaxPrompt(text, "fl2va",).missing,).toContain("no_placeholders",);
  });

  it("rejects wrapper text before the first heading", () => {
    const result = validateMinimaxPrompt(`Sure, here is your prompt:\n${FL2VA_LITERAL}`, "fl2va",);
    expect(result.missing,).toContain("wrapper_text",);
  });

  it("requires all six REF2VA headings", () => {
    const text = REF2VA_LITERAL.replace("retention_analysis:\n", "",);
    expect(validateMinimaxPrompt(text, "ref2va",).missing,).toContain("retention_analysis:",);
  });
});

describe("minimaxModeForWorkflow", () => {
  it("maps FL and fragment ids to fl2va", () => {
    for (
      const id of [
        "minimax-h3-video-fl2va-v1",
        "minimax-h3-video-fl2va-opt-v1",
        "minimax-h3-i2v-fragment-v1",
        "minimax-h3-t2v-fragment-v1",
      ]
    ) {
      expect(minimaxModeForWorkflow(id,),).toBe("fl2va",);
      expect(existsSync(`configs/workflows/${id}.json`,),).toBe(true,);
    }
  });

  it("maps REF2VA ids to ref2va", () => {
    for (
      const id of [
        "minimax-h3-video-ref2va-v1",
        "minimax-h3-video-ref2va-opt-v1",
        "minimax-h3-ref2va-fragment-v1",
      ]
    ) {
      expect(minimaxModeForWorkflow(id,),).toBe("ref2va",);
      expect(existsSync(`configs/workflows/${id}.json`,),).toBe(true,);
    }
  });

  it("leaves other workflows alone", () => {
    for (const id of [undefined, "sdxl-v1", "txt2video", "minimax-h3-image-t2i-v1",]) {
      expect(minimaxModeForWorkflow(id,),).toBeNull();
    }
  });
});

describe("assembleMinimaxPrompt", () => {
  it("assembles the FL2VA grammar with alignment, style, shots, narration and camera", () => {
    const result = assembleMinimaxPrompt({
      mode: "fl2va",
      shots: [
        {
          description: "  A cyclist waits at the curb.  ",
          startMs: 0,
          narration: "Rain begins.",
          camera: "Wide static.",
        },
        { description: "The umbrella opens.", startMs: 2_100, },
        { description: "A final wide shot.", startMs: 65_432, },
      ],
      style: " Cinematic 35mm. ",
      soundscape: " Rain on pavement. ",
      music: " Low piano. ",
      durationSeconds: 70,
    },);

    expect(result,).toEqual({
      ok: true,
      prompt: [
        "How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 3) aligns with the 70.00-second mark of the target video.",
        "",
        "integrated_multimodal_description:\nCinematic 35mm.\n\n[Shot 1] A cyclist waits at the curb.\nNarration: Rain begins.\nCamera: Wide static.\n\n[Shot 2] At 00:02.100 — The umbrella opens.\n\n[Shot 3] At 01:05.432 — A final wide shot.",
        "overall_soundscape:\nRain on pavement.",
        "non_diegetic_music:\nLow piano.",
      ].join("\n\n",),
    },);

    if (result.ok) {
      expect(validateMinimaxPrompt(result.prompt, "fl2va",),).toEqual({ ok: true, missing: [], },);
    }
  });

  it("assembles the REF2VA grammar with reference labels and retention rows", () => {
    const result = assembleMinimaxPrompt({
      mode: "ref2va",
      shots: [
        { description: "A yellow plane climbs.", startMs: 0, },
        { description: "The propeller fills the frame.", startMs: 2_000, camera: "Close-up.", },
      ],
      references: ["<Picture 1>", "<Picture 2>",],
      soundscape: "Straining engine.",
      music: "Tense strings.",
    },);

    expect(result,).toEqual({
      ok: true,
      prompt: [
        "subject_definitions:\n<Subject 1> is shown in <Picture 1>.\n<Subject 2> is shown in <Picture 2>.",
        "summary:\nA yellow plane climbs.",
        "retention_analysis:\n<Subject 1> (appears in [Shot 1]): fully_preserved\n<Subject 2> (appears in [Shot 1]): fully_preserved",
        "detailed_description:\n[Shot 1] A yellow plane climbs.\n\n[Shot 2] At 00:02.000 — The propeller fills the frame.\nCamera: Close-up.",
        "overall_soundscape:\nStraining engine.",
        "non_diegetic_music:\nTense strings.",
      ].join("\n\n",),
    },);

    if (result.ok) {
      expect(
        validateMinimaxPrompt(result.prompt, "ref2va", { references: ["<Picture 1>", "<Picture 2>",], },),
      ).toEqual({ ok: true, missing: [], },);
    }
  });

  it("fills N/A sections for REF2VA without references or endpoints", () => {
    const result = assembleMinimaxPrompt({
      mode: "ref2va",
      shots: [{ description: "A lone figure walks.", startMs: 0, },],
    },);

    expect(result,).toEqual({
      ok: true,
      prompt: [
        "subject_definitions:\nN/A",
        "summary:\nA lone figure walks.",
        "retention_analysis:\nN/A",
        "detailed_description:\n[Shot 1] A lone figure walks.",
        "overall_soundscape:\nN/A",
        "non_diegetic_music:\nN/A",
      ].join("\n\n",),
    },);

    if (result.ok) {
      expect(validateMinimaxPrompt(result.prompt, "ref2va",).ok,).toBe(true,);
    }
  });

  it("clamps non-positive and non-finite cut offsets to 00:00.000", () => {
    const cutLine = (startMs: number,) => {
      const result = assembleMinimaxPrompt({
        mode: "fl2va",
        shots: [{ description: "Opening.", startMs: 0, }, { description: "Cut.", startMs, },],
      },);

      return result.ok ? result.prompt.split("\n",).find((line,) => line.startsWith("[Shot 2]",)) : null;
    };

    expect(cutLine(-5,),).toBe("[Shot 2] At 00:00.000 — Cut.",);
    expect(cutLine(Number.NaN,),).toBe("[Shot 2] At 00:00.000 — Cut.",);
    expect(cutLine(59_999,),).toBe("[Shot 2] At 00:59.999 — Cut.",);
    expect(cutLine(60_000,),).toBe("[Shot 2] At 01:00.000 — Cut.",);
  });

  it("reports shot_order when cut times are not strictly increasing", () => {
    const result = assembleMinimaxPrompt({
      mode: "fl2va",
      shots: [
        { description: "One.", startMs: 0, },
        { description: "Two.", startMs: 5_000, },
        { description: "Three.", startMs: 2_000, },
      ],
    },);

    expect(result,).toEqual({ ok: false, missing: ["shot_order",], },);
  });

  it("reports shot_1 when no shots are supplied", () => {
    expect(assembleMinimaxPrompt({ mode: "fl2va", shots: [], },),).toEqual({
      ok: false,
      missing: ["shot_1",],
    },);
  });
});
