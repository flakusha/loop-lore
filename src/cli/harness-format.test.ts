// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness human row formatting: semantic symbols, tier fallback and unknown
 * shape handling. Runtime tier resolution is covered in utils/symbols.test.ts
 * and the CLI wiring in bin/lolo.headless.test.ts.
 */
import { describe, expect, it, } from "bun:test";
import { formatHarnessHuman, } from "./harness-format";

const PUA = /[\uE000-\uF8FF]/;

const RUNS = {
  items: [
    {
      runId: "run-1",
      result: "ok",
      taskType: "codex",
      model: "gpt-5",
      durationMs: 1200,
      tokensIn: 10,
      tokensOut: 5,
      task: "Fix it",
    },
    {
      runId: "run-2",
      result: "error",
      taskType: "chat",
      model: "mini",
      durationMs: 300,
      tokensIn: 1,
      tokensOut: 2,
      task: "Break it",
    },
  ],
};

describe("formatHarnessHuman", () => {
  it("renders run rows with semantic symbols per tier", () => {
    const utf = formatHarnessHuman("runs", RUNS, "utf",);
    expect(utf,).toBe(
      "✔ run-1  ok  codex  gpt-5  1200ms  15tok  Fix it\n✘ run-2  error  chat  mini  300ms  3tok  Break it",
    );

    expect(utf,).not.toMatch(PUA,);

    const ascii = formatHarnessHuman("runs", RUNS, "ascii",);
    expect(ascii,).toContain("+ run-1",);
    expect(ascii,).toContain("x run-2",);
    expect(ascii,).not.toMatch(PUA,);

    const nerd = formatHarnessHuman("runs", RUNS, "nerd",);
    expect(nerd,).toContain("\uf00c run-1",);
    expect(nerd,).toContain("\uf00d run-2",);
  });

  it("renders run detail with a result marker and warning/bullet lines", () => {
    const detail = {
      runId: "run-1",
      result: "error",
      taskType: "codex",
      model: "gpt-5",
      task: "Fix it",
      durationMs: 1200,
      tokensIn: 10,
      tokensOut: 5,
      costUsd: 0.01,
      error: "boom",
      pattern: "retry",
      tools: ["read", "edit",],
    };

    expect(formatHarnessHuman("run", detail, "utf",),).toBe(
      "✘ run-1  error  codex  gpt-5\n• Fix it\n• 1200ms  15tok  $0.01\n⚠ boom\n• pattern retry\n• tools read, edit",
    );
  });

  it("maps queue statuses and omits the prompt", () => {
    const queue = {
      items: [
        { id: "t1", profile: "p", status: "completed", priority: 5, chatId: "c1", prompt: "secret prompt", },
        { id: "t2", profile: "p", status: "failed", priority: 4, chatId: "c1", prompt: "secret prompt", },
        { id: "t3", profile: "p", status: "running", priority: 3, chatId: "c1", prompt: "secret prompt", },
        { id: "t4", profile: "p", status: "queued", priority: 2, chatId: "c1", prompt: "secret prompt", },
        { id: "t5", profile: "p", status: "cancelled", priority: 1, chatId: "c1", prompt: "secret prompt", },
      ],
    };

    const out = formatHarnessHuman("queue", queue, "utf",);
    expect(out,).toBe(
      [
        "✔ t1  p  completed  prio 5  c1",
        "⚠ t2  p  failed  prio 4  c1",
        "▸ t3  p  running  prio 3  c1",
        "• t4  p  queued  prio 2  c1",
        "• t5  p  cancelled  prio 1  c1",
      ].join("\n",),
    );

    expect(out,).not.toContain("secret prompt",);
  });

  it("renders escalations with warnings and reports with bullets", () => {
    const escalations = {
      items: [{
        id: "e1",
        kind: "repo-access",
        subjectId: "sub",
        targetPath: "/tmp/x",
        rationale: "need it",
      },],
    };

    expect(formatHarnessHuman("escalations", escalations, "utf",),).toBe(
      "⚠ e1  repo-access  sub  /tmp/x  need it",
    );

    const reports = {
      items: [{ id: "r1", source: "harness", category: "timeout", tool: "codex", count: 2, detail: "timed out", },],
      total: 1,
    };

    expect(formatHarnessHuman("reports", reports, "utf",),).toBe(
      "• r1  harness/timeout  codex  count 2  timed out",
    );
  });

  it("renders empty lists and returns undefined for unknown shapes", () => {
    expect(formatHarnessHuman("runs", { items: [], }, "utf",),).toBe("• no runs",);
    expect(formatHarnessHuman("queue", { items: [], }, "ascii",),).toBe("* no queue turns",);
    expect(formatHarnessHuman("escalations", { items: [], }, "utf",),).toBe("• no escalations",);
    expect(formatHarnessHuman("reports", { items: [], total: 0, }, "utf",),).toBe("• no reports",);

    expect(formatHarnessHuman("runs", {}, "utf",),).toBeUndefined();
    expect(formatHarnessHuman("run", { items: [], }, "utf",),).toBeUndefined();
    expect(formatHarnessHuman("queue", { items: "bad", }, "utf",),).toBeUndefined();
  });
});
