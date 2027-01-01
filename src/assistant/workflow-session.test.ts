// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Tests for the workflow session store: one active run per chat.

import { describe, expect, test, } from "bun:test";
import type { AssistantWorkflowConfig, } from "../config/sections/templates";
import {
  cancelSession,
  clearSessions,
  emitSessionTrace,
  getSession,
  missingStepIds,
  nextStepId,
  sessionTraceFact,
  startSession,
} from "./workflow-session";

function makeWorkflow(id: string,): AssistantWorkflowConfig {
  return {
    id,
    name: id,
    steps: [
      { id: "a", name: "A", type: "text", formatTemplate: "A: {value}", },
      { id: "b", name: "B", type: "text", formatTemplate: "B: {value}", },
    ],
    dispatch: { backend: "b", target: "t", payloadTemplate: {}, },
  };
}

describe("workflow sessions", () => {
  test("start/get/cancel round-trip per chat", () => {
    clearSessions();
    expect(getSession("chat-1",),).toBeUndefined();
    const session = startSession("chat-1", makeWorkflow("w",),);
    expect(getSession("chat-1",),).toBe(session,);
    expect(getSession("chat-2",),).toBeUndefined();
    expect(cancelSession("chat-1",),).toBe(true,);
    expect(cancelSession("chat-1",),).toBe(false,);
    expect(getSession("chat-1",),).toBeUndefined();
  });

  test("starting replaces the previous run", () => {
    clearSessions();
    const first = startSession("chat-1", makeWorkflow("w1",),);
    const second = startSession("chat-1", makeWorkflow("w2",),);
    expect(second,).not.toBe(first,);
    expect(getSession("chat-1",)?.workflow.id,).toBe("w2",);
    clearSessions();
  });

  test("nextStepId follows fill order", () => {
    clearSessions();
    const session = startSession("chat-1", makeWorkflow("w",),);
    expect(nextStepId(session,),).toBe("a",);
    session.run.values.a = "filled";
    expect(nextStepId(session,),).toBe("b",);
    session.run.values.b = "filled";
    expect(nextStepId(session,),).toBeUndefined();
    clearSessions();
  });

  test("optional steps are never offered and never block dispatch", () => {
    clearSessions();
    const workflow = makeWorkflow("w-opt",);
    workflow.steps.push({
      id: "style",
      name: "Style",
      type: "text",
      formatTemplate: "Style: {value}",
      required: false,
    },);

    const session = startSession("chat-1", workflow,);
    expect(nextStepId(session,),).toBe("a",);
    session.run.values.a = "filled";
    session.run.values.b = "filled";
    // Optional step left unfilled — nothing is offered and the run can dispatch.
    expect(nextStepId(session,),).toBeUndefined();
    expect(missingStepIds(session,),).toEqual([],);
    clearSessions();
  });
});

describe("workflow session trace facts (S2)", () => {
  test("started sessions carry a stable id; facts report filled/ready without values", () => {
    clearSessions();
    const session = startSession("chat-trace", makeWorkflow("w-trace",),);
    expect(typeof session.id,).toBe("string",);
    expect(session.id!.length,).toBeGreaterThan(0,);

    const started = sessionTraceFact(session, "started", "chat-trace",);
    expect(started,).toMatchObject({
      sessionId: session.id,
      workflowId: "w-trace",
      chatId: "chat-trace",
      event: "started",
      ready: false,
    },);

    session.run.values.a = "SECRET-STEP-VALUE";
    const filled = sessionTraceFact(session, "filled", "chat-trace",);
    expect(filled.filledStepIds,).toEqual(["a",],);
    expect(filled.ready,).toBe(false,);
    expect(JSON.stringify(filled,),).not.toContain("SECRET-STEP-VALUE",);

    session.run.values.b = "done";
    const ready = sessionTraceFact(session, "ready", "chat-trace",);
    expect(ready.ready,).toBe(true,);
    expect(ready.filledStepIds,).toEqual(["a", "b",],);

    emitSessionTrace(session, "cancelled", "chat-trace",); // gated no-op when disabled; must not throw
    clearSessions();
  });

  test("each started session gets a distinct id", () => {
    clearSessions();
    const first = startSession("chat-1", makeWorkflow("w",),);
    const second = startSession("chat-2", makeWorkflow("w",),);
    expect(first.id,).not.toBe(second.id,);
    clearSessions();
  });
});
