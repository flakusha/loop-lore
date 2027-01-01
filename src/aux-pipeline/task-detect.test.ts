// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { detectAuxTask, } from "./task-detect";
import type { AuxTaskName, } from "./types";

function sys(content: string,): Array<{ role: string; content: string }> {
  return [
    { role: "system", content, },
    { role: "user", content: "hi", },
  ];
}

describe("detectAuxTask", () => {
  test("empty message list maps to null", () => {
    expect(detectAuxTask([],),).toBeNull();
  });

  test("no system message maps to null", () => {
    expect(detectAuxTask([{ role: "user", content: "transition detector", },],),).toBeNull();
  });

  test("empty system content maps to null", () => {
    expect(detectAuxTask([{ role: "system", content: "", },],),).toBeNull();
  });

  test("system content with no marker maps to null (prompt override fallthrough)", () => {
    expect(detectAuxTask(sys("You are a fully custom prompt.",),),).toBeNull();
  });

  test("each default prompt marker detects its task", () => {
    const cases: Array<[AuxTaskName, string,]> = [
      ["transition", "the transition detector watches the scene",],
      ["intent", "Classify the user message intent now",],
      ["intent", "You are a turn director for a roleplay chat",],
      ["gm-tool", "the GM tool detector reads dice rolls",],
      ["nsfw", "the content rating classifier scores text",],
      ["moderation", "the content moderation classifier flags abuse",],
      ["injection-check", "a prompt-injection detector guards the prompt",],
      ["memory", "Extract key facts from the transcript",],
    ];

    for (const [task, prompt,] of cases) {
      expect(detectAuxTask(sys(prompt,),),).toBe(task,);
    }
  });

  test("first matching table entry wins", () => {
    // "intent" precedes "gm-tool" in TASK_MARKERS.
    const both = "Classify the user message intent\nGM tool detector";
    expect(detectAuxTask(sys(both,),),).toBe("intent",);
    // "transition" precedes "intent".
    expect(detectAuxTask(sys("transition detector; Classify the user message intent",),),).toBe("transition",);
  });

  test("markers are matched in user/system content only via the system role", () => {
    const msgs = [
      { role: "user", content: "GM tool detector", },
      { role: "system", content: "Extract key facts", },
    ];

    expect(detectAuxTask(msgs,),).toBe("memory",);
  });
});
