// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import type { AssistantWorkflowConfig, } from "../../config/sections/templates";
import type { WorkflowSession, } from "../workflow-session";
import {
  fillNextStep,
  formatWorkflowPreview,
  formatWorkflowProgress,
} from "./workflow";

const WORKFLOW: AssistantWorkflowConfig = {
  id: "story-setup",
  name: "Story Setup",
  triggers: ["setup",],
  steps: [
    {
      id: "subject",
      name: "Subject",
      type: "text",
      description: "Who is the story about?",
      recommendations: ["a knight", "a robot",],
      formatTemplate: "Subject: {value}",
    },
    {
      id: "tone",
      name: "Tone",
      type: "choice",
      options: ["warm", "grim",],
      formatTemplate: "Tone: {value}",
    },
    {
      id: "extras",
      name: "Extras",
      type: "multi",
      required: false,
      formatTemplate: "Extras: {value}",
    },
  ],
  dispatch: {
    backend: "assistant-create",
    target: "chat",
    payloadTemplate: { prompt: "{prompt}", },
  },
};

function sessionWith(values: WorkflowSession["run"]["values"],): WorkflowSession {
  return {
    id: "session-1",
    workflow: WORKFLOW,
    run: { workflowId: WORKFLOW.id, values, confirmed: false, },
  };
}

describe("formatWorkflowPreview", () => {
  test("lists steps with options and recommendations only when present", () => {
    const preview = formatWorkflowPreview(sessionWith({},),);
    expect(preview,).toBe(
      "**Story Setup** — answer each step in order:\n" +
        "- **Subject**: Who is the story about? (e.g. a knight; a robot)\n" +
        "- **Tone**:  [warm | grim]\n" +
        "- **Extras**: \n" +
        "\nReply with the first step, or `/workflow cancel` to abort.",
    );
  });
});

describe("formatWorkflowProgress", () => {
  test("names the next required step after a fill", () => {
    const progress = formatWorkflowProgress(sessionWith({ subject: "a knight", },),);
    expect(progress,).toBe("**Story Setup** — step 2/3 saved. Next: **Tone**",);
  });

  test("assembled prompt replaces the next-step prompt once required steps are filled", () => {
    const progress = formatWorkflowProgress(
      sessionWith({ subject: "a knight", tone: "grim", extras: ["rain", "fog",], },),
    );

    expect(progress,).toBe(
      "**Story Setup** — all 3 steps filled.\n\n" +
        "Subject: a knight\nTone: grim\nExtras: rain, fog\n\n" +
        "Reply `/workflow confirm` to dispatch, or `/workflow cancel` to abort.",
    );
  });

  test("unfilled optional steps are skipped in the assembled prompt", () => {
    const progress = formatWorkflowProgress(sessionWith({ subject: "a knight", tone: "warm", },),);
    expect(progress,).toContain("Subject: a knight\nTone: warm\n\nReply",);
    expect(progress,).not.toContain("Extras:",);
  });
});

describe("fillNextStep", () => {
  test("records the trimmed value and reports the following step", () => {
    const session = sessionWith({},);
    const progress = fillNextStep(session, "  a robot  ",);
    expect(session.run.values.subject,).toBe("a robot",);
    expect(progress,).toBe("**Story Setup** — step 2/3 saved. Next: **Tone**",);
  });

  test("rejects an invalid choice without recording it", () => {
    const session = sessionWith({ subject: "a knight", },);
    const progress = fillNextStep(session, "spooky",);
    expect(progress,).toBe(
      '**Step rejected:** workflows.story-setup.steps.tone invalid option "spooky"',
    );

    expect(session.run.values.tone,).toBeUndefined();
  });

  test("reports completion instead of filling when no required step remains", () => {
    const session = sessionWith({ subject: "a knight", tone: "warm", },);
    expect(fillNextStep(session, "anything",),).toBe(
      "All steps are filled — reply `/workflow confirm` to dispatch, or `/workflow cancel` to abort.",
    );

    expect(session.run.values.extras,).toBeUndefined();
  });
});
