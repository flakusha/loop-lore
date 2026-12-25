// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Direct behavioural tests for the pure helpers in ./workflow.ts.
// RESOURCE CONTRACT (parallel-safe): in-memory session fixtures only — no DB,
// no network, no fs, no env mutation, no shared mutable state.

import { describe, expect, test, } from "bun:test";
import type { AssistantWorkflowConfig, } from "../../config/sections/templates";
import type { WorkflowSession, } from "../workflow-session";
import { fillNextStep, formatWorkflowPreview, formatWorkflowProgress, } from "./workflow";

const WORKFLOW: AssistantWorkflowConfig = {
  id: "scene-draft",
  name: "Scene Draft",
  steps: [
    {
      id: "tone",
      name: "Tone",
      description: "Writing voice",
      type: "text",
      recommendations: ["warm", "dry",],
      minLength: 3,
      formatTemplate: "Tone: {value}",
    },
    {
      id: "mood",
      name: "Mood",
      type: "choice",
      options: ["bright", "dark",],
      recommendations: ["bright",],
      formatTemplate: "Mood: {value}",
    },
    {
      id: "extra",
      name: "Extra",
      type: "text",
      required: false,
      formatTemplate: "Extra: {value}",
    },
  ],
  dispatch: {
    backend: "stub",
    target: "POST /api/stub",
    payloadTemplate: { prompt: "{prompt}", },
  },
};

function session(): WorkflowSession {
  return {
    id: "test-session",
    workflow: WORKFLOW,
    run: { workflowId: WORKFLOW.id, values: {}, confirmed: false, },
  };
}

describe("formatWorkflowPreview", () => {
  test("renders step names, descriptions, options and recommendations in order", () => {
    expect(formatWorkflowPreview(session(),),).toBe(
      "**Scene Draft** — answer each step in order:\n" +
        "- **Tone**: Writing voice (e.g. warm; dry)\n" +
        "- **Mood**:  [bright | dark] (e.g. bright)\n" +
        "- **Extra**: \n" +
        "\nReply with the first step, or `/workflow cancel` to abort.",
    );
  });
});

describe("formatWorkflowProgress", () => {
  test("prompts for next required step with description", () => {
    expect(formatWorkflowProgress(session(),),).toBe(
      "**Scene Draft** — step 1/3 saved. Next: **Tone** — Writing voice",
    );
  });

  test("omits description suffix when the next step has none", () => {
    const s = session();
    s.run.values["tone"] = "warm";

    expect(formatWorkflowProgress(s,),).toBe(
      "**Scene Draft** — step 2/3 saved. Next: **Mood**",
    );
  });

  test("shows assembled prompt and confirmation prompt when required steps are filled", () => {
    const s = session();
    s.run.values["tone"] = "warm";
    s.run.values["mood"] = "bright";

    expect(formatWorkflowProgress(s,),).toBe(
      "**Scene Draft** — all 3 steps filled.\n\n" +
        "Tone: warm\nMood: bright\n\n" +
        "Reply `/workflow confirm` to dispatch, or `/workflow cancel` to abort.",
    );
  });
});

describe("fillNextStep", () => {
  test("stores a validated value and returns the next-step prompt", () => {
    const s = session();
    expect(fillNextStep(s, "  warm  ",),).toBe(
      "**Scene Draft** — step 2/3 saved. Next: **Mood**",
    );

    expect(s.run.values,).toEqual({ tone: "warm", },);
  });

  test("returns the confirmation prompt after the last required step", () => {
    const s = session();
    fillNextStep(s, "warm",);
    expect(fillNextStep(s, "bright",),).toBe(
      "**Scene Draft** — all 3 steps filled.\n\n" +
        "Tone: warm\nMood: bright\n\n" +
        "Reply `/workflow confirm` to dispatch, or `/workflow cancel` to abort.",
    );

    expect(s.run.values,).toEqual({ tone: "warm", mood: "bright", },);
  });

  test("reports validation errors and leaves run values untouched", () => {
    const s = session();

    expect(fillNextStep(s, "  ",),).toBe(
      "**Step rejected:** workflows.scene-draft.steps.tone must not be empty",
    );

    expect(fillNextStep(s, "ab",),).toBe(
      "**Step rejected:** workflows.scene-draft.steps.tone must be at least 3 characters",
    );

    expect(s.run.values,).toEqual({},);

    fillNextStep(s, "warm",);
    expect(fillNextStep(s, "neon",),).toBe(
      '**Step rejected:** workflows.scene-draft.steps.mood invalid option "neon"',
    );

    expect(s.run.values,).toEqual({ tone: "warm", },);
  });

  test("reports all-filled when no required step remains", () => {
    const s = session();
    fillNextStep(s, "warm",);
    fillNextStep(s, "bright",);

    expect(fillNextStep(s, "ignored",),).toBe(
      "All steps are filled — reply `/workflow confirm` to dispatch, or `/workflow cancel` to abort.",
    );

    expect(s.run.values["extra"],).toBeUndefined();
  });
});
