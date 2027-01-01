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

  it("appends queue occupancy summary lines and tolerates empty occupancy", () => {
    const base = {
      items: [{ id: "t1", profile: "p", status: "running", priority: 1, chatId: "c1", },],
    };

    const withOccupancy = {
      ...base,
      occupancy: [
        { profile: "omp", queued: 2, running: 1, },
        { profile: "codex", queued: 0, running: 3, },
      ],
    };

    const out = formatHarnessHuman("queue", withOccupancy, "utf",);
    expect(out,).toBe(
      [
        "▸ t1  p  running  prio 1  c1",
        "• omp  queued 2  running 1",
        "• codex  queued 0  running 3",
      ].join("\n",),
    );

    expect(formatHarnessHuman("queue", { ...base, occupancy: [], }, "utf",),).toBe(
      formatHarnessHuman("queue", base, "utf",),
    );

    expect(formatHarnessHuman("queue", base, "utf",),).toBe("▸ t1  p  running  prio 1  c1",);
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

  it("renders stats, usage, permissions, models and settings across tiers", () => {
    const stats = {
      totals: { runs: 4, failures: 1, avgMs: 250, costUsd: 0.3, tokensIn: 200, tokensOut: 100, },
      byModel: [{ model: "gpt-5", runs: 2, failures: 0, avgMs: 100, costUsd: 0.1, tokensIn: 50, tokensOut: 20, },],
      byTaskType: [{ taskType: "codex", runs: 2, failures: 1, avgMs: 150, },],
      byPattern: [{ pattern: "retry", runs: 1, failures: 1, },],
      toolingGaps: [{ toolingGap: "lint", count: 3, },],
    };

    expect(formatHarnessHuman("stats", stats, "utf",),).toBe(
      [
        "✔ totals  4 runs  1 failures  250ms avg  300tok  $0.3",
        "• model gpt-5  2 runs  0 failures  100ms avg  70tok  $0.1",
        "• task codex  2 runs  1 failures  150ms avg  0tok  $",
        "• pattern retry  1 runs  1 failures  0ms avg  0tok  $",
        "⚠ gap lint  count 3",
      ].join("\n",),
    );

    expect(formatHarnessHuman("stats", stats, "ascii",),).toContain("+ totals",);
    expect(formatHarnessHuman("stats", stats, "ascii",),).toContain("! gap lint",);
    expect(formatHarnessHuman("stats", stats, "nerd",),).toContain("\uf00c totals",);

    const usage = {
      items: [
        {
          profile: "omp",
          breakerOpen: true,
          breakerTrips: 2,
          breakerCooldownRemainingMs: 5000,
          dispatchesInWindow: 3,
          tokensInDay: 40,
        },
        { profile: "codex", breakerOpen: false, breakerTrips: 0, breakerCooldownRemainingMs: 0, },
      ],
    };

    expect(formatHarnessHuman("usage", usage, "utf",),).toBe(
      [
        "⚠ omp  breaker open  trips 2  cooldown 5000ms  dispatches 3  tokens 40",
        "✔ codex  breaker closed  trips 0  cooldown 0ms  dispatches -  tokens -",
      ].join("\n",),
    );

    expect(formatHarnessHuman("usage", usage, "ascii",),).toContain("! omp",);
    expect(formatHarnessHuman("usage", usage, "nerd",),).toContain("\uf12a omp",);

    const permissions = {
      items: [{
        id: "perm-1",
        profile: "omp",
        tool: "fs/write_text_file",
        input: { content: "top secret token", },
        cwd: "/tmp/work",
        arrival: 1000,
        undeliverableReason: "no subscriber",
      },],
    };

    const permissionsOut = formatHarnessHuman("permissions", permissions, "utf",);
    expect(permissionsOut,).toBe("⚠ perm-1  omp  fs/write_text_file  /tmp/work  1000  no subscriber",);
    expect(permissionsOut,).not.toContain("top secret token",);
    expect(permissionsOut,).not.toContain("input",);
    expect(formatHarnessHuman("permissions", permissions, "ascii",),).toContain("! perm-1",);
    expect(formatHarnessHuman("permissions", permissions, "nerd",),).toContain("\uf12a perm-1",);

    const models = {
      items: [
        {
          profile: "omp",
          harness: "omp",
          model: "gpt-5",
          source: "harness",
          capabilities: { contextWindow: 128000, supportsTools: true, },
        },
        { profile: "fallback", harness: "codex", model: "mini", source: "static", reason: "offline", },
      ],
    };

    expect(formatHarnessHuman("models", models, "utf",),).toBe(
      "✔ omp/omp  gpt-5  harness  ctx 128000  tools yes\n• fallback/codex  mini  static  offline",
    );

    expect(formatHarnessHuman("models", models, "ascii",),).toContain("+ omp/omp",);
    expect(formatHarnessHuman("models", models, "nerd",),).toContain("\uf00c omp/omp",);

    const settings = {
      enabled: true,
      repoAccessEnabled: false,
      profiles: [
        { name: "omp", flavor: "omp", enabled: true, availability: { available: true, version: "1.0", }, },
        {
          name: "draft",
          flavor: "codex",
          enabled: false,
          availability: { available: false, reason: "not found", },
          fileCommandRequired: true,
        },
      ],
    };

    expect(formatHarnessHuman("settings", settings, "utf",),).toBe(
      [
        "[x] harness enabled",
        "[ ] repo access disabled",
        "[x] omp  omp  enabled  available",
        "[ ] draft  codex  disabled  unavailable: not found  command required",
      ].join("\n",),
    );

    expect(formatHarnessHuman("settings", settings, "ascii",),).toContain("[x] harness enabled",);
    expect(formatHarnessHuman("settings", settings, "nerd",),).toContain("\uf14a harness enabled",);
  });

  it("renders empty lists and returns undefined for unknown shapes", () => {
    expect(formatHarnessHuman("runs", { items: [], }, "utf",),).toBe("• no runs",);
    expect(formatHarnessHuman("queue", { items: [], }, "ascii",),).toBe("* no queue turns",);
    expect(formatHarnessHuman("escalations", { items: [], }, "utf",),).toBe("• no escalations",);
    expect(formatHarnessHuman("reports", { items: [], total: 0, }, "utf",),).toBe("• no reports",);

    expect(formatHarnessHuman("runs", {}, "utf",),).toBeUndefined();
    expect(formatHarnessHuman("run", { items: [], }, "utf",),).toBeUndefined();
    expect(formatHarnessHuman("queue", { items: "bad", }, "utf",),).toBeUndefined();
    expect(formatHarnessHuman("usage", { items: [], }, "utf",),).toBe("• no usage rows",);
    expect(formatHarnessHuman("permissions", { items: [], }, "utf",),).toBe("• no permissions",);
    expect(formatHarnessHuman("models", { items: [], }, "utf",),).toBe("• no models",);
    expect(formatHarnessHuman("settings", { enabled: false, profiles: [], }, "utf",),).toBe(
      "[ ] harness disabled\n• no profiles",
    );

    expect(formatHarnessHuman("stats", {}, "utf",),).toBeUndefined();
    expect(formatHarnessHuman("settings", { profiles: [], }, "utf",),).toBeUndefined();
    expect(formatHarnessHuman("usage", "bad", "utf",),).toBeUndefined();
    expect(formatHarnessHuman("permissions", { items: "bad", }, "utf",),).toBeUndefined();
    expect(formatHarnessHuman("models", { items: "bad", }, "utf",),).toBeUndefined();
  });
});
