// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import type { QueuedTurn, SandboxFiles, } from "./api";
import {
  formatDuration,
  formatEmptyRuns,
  formatQueueTurn,
  formatRunDetail,
  formatRunFiles,
  formatRunLine,
  formatSettingsProfile,
  formatSettingsSummary,
  formatStats,
  formatUsage,
  resultMarker,
  truncateTask,
} from "./display";
import type {
  HarnessProfileUsage,
  HarnessRunDetail,
  HarnessRunSummary,
  HarnessSettingsView,
  HarnessStats,
} from "./types";

describe("formatDuration", () => {
  it("formats milliseconds under 1s", () => {
    expect(formatDuration(0,),).toBe("0ms",);
    expect(formatDuration(500,),).toBe("500ms",);
    expect(formatDuration(999,),).toBe("999ms",);
  });

  it("formats seconds for sub-minute durations", () => {
    expect(formatDuration(1000,),).toBe("1.0s",);
    expect(formatDuration(1500,),).toBe("1.5s",);
    // Last ms before the guard: one more ms rounds up to a full minute.
    expect(formatDuration(59_949,),).toBe("59.9s",);
  });

  it("falls to the minute arm before a sub-minute value rounds up to 60s", () => {
    expect(formatDuration(59_999,),).not.toContain("60.0s",);
  });

  it("formats minutes and seconds for longer durations", () => {
    expect(formatDuration(60_000,),).toBe("1m0s",);
    expect(formatDuration(90_000,),).toBe("1m30s",);
    expect(formatDuration(3_600_000,),).toBe("60m0s",);
  });
});

describe("truncateTask", () => {
  it("returns short tasks unchanged", () => {
    expect(truncateTask("fix bug",),).toBe("fix bug",);
    expect(truncateTask("a".repeat(48,),),).toBe("a".repeat(48,),);
  });

  it("truncates long tasks with ellipsis", () => {
    const long = "a".repeat(100,);
    const result = truncateTask(long,);
    expect(result.length,).toBe(48,);
    expect(result.endsWith("…",),).toBe(true,);
  });

  it("exactly-max-length tasks are returned unchanged", () => {
    expect(truncateTask("a".repeat(47,),),).toBe("a".repeat(47,),);
  });
});

describe("formatRunLine", () => {
  const makeSummary = (overrides: Partial<HarnessRunSummary> = {},): HarnessRunSummary => ({
    runId: "run-1",
    ts: "2026-01-01T00:00:00Z",
    durationMs: 12_000,
    task: "Implement feature X",
    taskType: "chat",
    model: "gpt-4o",
    toolCount: 3,
    result: "ok",
    error: null,
    costUsd: 0.05,
    tokensIn: 1000,
    tokensOut: 500,
    branch: "main",
    gitSha: "abc123def456",
    pid: 12345,
    turnId: "turn-1",
    instanceId: null,
    ...overrides,
  });

  it("includes duration and model", () => {
    const line = formatRunLine(makeSummary({ durationMs: 90_000, model: "claude-3-5", },),);
    expect(line,).toContain("1m30s",);
    expect(line,).toContain("[claude-3-5]",);
  });

  it("includes task (truncated if long)", () => {
    const longTask = "x".repeat(80,);
    const line = formatRunLine(makeSummary({ task: longTask, },),);
    expect(line,).not.toContain(longTask,);
    expect(line,).toContain("x".repeat(47,),);
  });

  it("renders a failed run with error marker", () => {
    const line = formatRunLine(makeSummary({ error: "oops", result: "error", },),);
    expect(line,).toContain("✘",);
    expect(line,).toContain("{red-fg",);
  });

  it("renders a successful run with ok marker", () => {
    const line = formatRunLine(makeSummary({ error: null, result: "ok", },),);
    expect(line,).toContain("✔",);
    expect(line,).toContain("{green-fg",);
  });

  it("marks a non-ok result as failed even when error is null", () => {
    const line = formatRunLine(makeSummary({ result: "timeout", error: null, },),);
    expect(line,).toContain("✘",);
  });

  it("shows token count", () => {
    const line = formatRunLine(makeSummary({ tokensIn: 2000, tokensOut: 1000, },),);
    expect(line,).toContain("+3000t",);
  });

  it("shows cost", () => {
    const line = formatRunLine(makeSummary({ costUsd: 0.23, },),);
    expect(line,).toContain("$0.23",);
  });

  it("shows sub-cent cost with extra precision", () => {
    const line = formatRunLine(makeSummary({ costUsd: 0.0003, },),);
    expect(line,).toContain("<0.001",);
  });
});

describe("formatEmptyRuns", () => {
  it("contains the empty-state indicator", () => {
    expect(formatEmptyRuns(),).toContain("No harness runs",);
  });
});

describe("formatRunDetail", () => {
  const makeDetail = (overrides: Partial<HarnessRunDetail> = {},): HarnessRunDetail => ({
    runId: "run-42",
    ts: "2026-01-01T12:34:56.789Z",
    durationMs: 67_890,
    task: "Refactor the widget factory",
    taskType: "auto-gen",
    model: "claude-sonnet",
    toolCount: 5,
    result: "ok",
    error: null,
    costUsd: 0.1234,
    tokensIn: 3000,
    tokensOut: 1500,
    branch: null,
    gitSha: null,
    pid: null,
    turnId: null,
    instanceId: null,
    tools: ["read", "write", "bash", "grep", "edit",],
    pattern: "agent.edit",
    // "" is what the server actually sends for a run with no pattern detail:
    // `patternDetail` is a plain string on the record, never null.
    patternDetail: "",
    toolingGap: null,
    msg: null,
    ...overrides,
  });

  it("includes run id and duration", () => {
    const detail = formatRunDetail(makeDetail({ durationMs: 5000, },),);
    expect(detail,).toContain("run-42",);
    expect(detail,).toContain("5.0s",);
  });

  it("includes task and model", () => {
    const detail = formatRunDetail(makeDetail({ task: "My custom task", model: "my-model", },),);
    expect(detail,).toContain("My custom task",);
    expect(detail,).toContain("my-model",);
  });

  it("renders an error line when error is present", () => {
    const detail = formatRunDetail(makeDetail({ error: "segmentation fault", },),);
    expect(detail,).toContain("segmentation fault",);
    expect(detail,).toContain("{red-fg",);
  });

  it("does not include error block when error is null", () => {
    const detail = formatRunDetail(makeDetail({ error: null, },),);
    expect(detail,).not.toContain("Error:",);
  });

  it("includes tool list", () => {
    const detail = formatRunDetail(makeDetail({ tools: ["read", "write",], toolCount: 2, },),);
    expect(detail,).toContain("read, write",);
  });

  it("includes pattern and patternDetail", () => {
    const detail = formatRunDetail(makeDetail({
      pattern: "agent.edit",
      patternDetail: "inline patch",
    },),);

    expect(detail,).toContain("agent.edit / inline patch",);
  });

  it("includes tooling gap when present", () => {
    const detail = formatRunDetail(makeDetail({ toolingGap: "no file diff tool", },),);
    expect(detail,).toContain("no file diff tool",);
  });

  it("omits tooling gap when null", () => {
    const detail = formatRunDetail(makeDetail({ toolingGap: null, },),);
    expect(detail,).not.toContain("Tooling gap:",);
  });

  it("truncates git sha to 7 characters", () => {
    const detail = formatRunDetail(makeDetail({ gitSha: "deadbeef123456", },),);
    expect(detail,).toContain("deadbee",);
    expect(detail,).not.toContain("deadbeef123456",);
  });

  it("includes pid", () => {
    const detail = formatRunDetail(makeDetail({ pid: 42, },),);
    expect(detail,).toContain("42",);
  });

  it("includes msg when present", () => {
    const detail = formatRunDetail(makeDetail({ msg: "hello world", },),);
    expect(detail,).toContain("hello world",);
  });

  it("omits msg block when empty", () => {
    const detail = formatRunDetail(makeDetail({ msg: "", },),);
    expect(detail,).not.toContain("Msg:",);
  });

  it("renders null branch and gitSha as dashes", () => {
    const detail = formatRunDetail(makeDetail({ branch: null, gitSha: null, },),);
    expect(detail,).toContain("{bold}Branch:{/bold} —  {bold}SHA:{/bold} —",);
  });

  it("renders null pid as dash", () => {
    const detail = formatRunDetail(makeDetail({ pid: null, },),);
    expect(detail,).toContain("{bold}PID:{/bold} —",);
  });

  it("shows the turn id so a turn's rounds are recognizable", () => {
    expect(formatRunDetail(makeDetail({ turnId: "turn-7", },),),).toContain("{bold}Turn:{/bold} turn-7",);
  });

  it("renders a null turn id as a dash", () => {
    expect(formatRunDetail(makeDetail({ turnId: null, },),),).toContain("{bold}Turn:{/bold} —",);
  });

  it("renders an empty patternDetail without a trailing separator", () => {
    const detail = formatRunDetail(makeDetail({ patternDetail: "", },),);
    expect(detail,).not.toContain("undefined",);
    expect(detail,).toContain("Pattern:",);
  });

  it("renders null msg as omitted", () => {
    const detail = formatRunDetail(makeDetail({ msg: null, },),);
    expect(detail,).not.toContain("Msg:",);
  });

  // --- Markup escaping tests ---

  it("escapes braces in error in formatRunDetail", () => {
    const detail = makeDetail({ error: "{bold}bad{/bold}", },);
    const out = formatRunDetail(detail,);
    expect(out,).toContain("{open}bold{close}bad{open}/bold{close}",);
    expect(out,).not.toContain("{bold}bad{close}",);
  });

  it("escapes braces in task in formatRunDetail", () => {
    const detail = makeDetail({ task: "{red-fg}task{/red-fg}", },);
    const out = formatRunDetail(detail,);
    expect(out,).toContain("{open}red-fg{close}task{open}/red-fg{close}",);
  });

  it("escapes braces in msg in formatRunDetail", () => {
    const detail = makeDetail({ msg: "{bold}msg{/bold}", },);
    const out = formatRunDetail(detail,);
    expect(out,).toContain("{open}bold{close}msg{open}/bold{close}",);
  });
});

describe("formatUsage", () => {
  const usageRow = (overrides: Partial<HarnessProfileUsage> = {},): HarnessProfileUsage => ({
    profile: "p1",
    dispatchesInWindow: 1,
    tokensInDay: 10,
    quotaResetAt: null,
    quotaSurface: "none",
    breakerOpen: false,
    breakerCooldownRemainingMs: 0,
    breakerTrips: 0,
    tokensPerDayCap: 100,
    remainingTokensInDay: 90,
    rpmCap: 10,
    remainingDispatches: 9,
    ...overrides,
  });

  it("renders the empty state with no rows", () => {
    expect(formatUsage([],),).toBe("{gray-fg}Usage: no profiles{/gray-fg}",);
  });

  it("renders the empty state for undefined rows", () => {
    expect(formatUsage(undefined,),).toBe("{gray-fg}Usage: no profiles{/gray-fg}",);
  });

  it("renders one line per profile with budget and breaker state", () => {
    const out = formatUsage([
      usageRow(),
      usageRow({ profile: "p2", breakerOpen: true, remainingTokensInDay: null, },),
    ],);

    expect(out,).toContain("{bold}Usage{/bold}",);
    expect(out,).toContain("p1",);
    expect(out,).toContain("90/100 tokens left",);
    expect(out,).toContain("breaker closed",);
    expect(out,).toContain("p2",);
    expect(out,).toContain("breaker open",);
  });
});

describe("resultMarker", () => {
  it("renders a green check for ok results", () => {
    expect(resultMarker({ result: "ok", },),).toBe("{green-fg}✔{/green-fg}",);
  });

  it("renders a red cross for every non-ok result", () => {
    expect(resultMarker({ result: "error", },),).toBe("{red-fg}✘{/red-fg}",);
    expect(resultMarker({ result: "timeout", },),).toBe("{red-fg}✘{/red-fg}",);
    expect(resultMarker({ result: "cancelled", },),).toBe("{red-fg}✘{/red-fg}",);
  });
});

describe("formatStats", () => {
  const makeStats = (overrides: Partial<HarnessStats> = {},): HarnessStats => ({
    totals: {
      runs: 3,
      failures: 1,
      costUsd: 0.125,
      tokensIn: 1000,
      tokensOut: 500,
      avgMs: 250,
    },
    byModel: [
      {
        model: "gpt-4o",
        runs: 2,
        failures: 1,
        avgMs: 200,
        costUsd: 0.1,
        tokensIn: 800,
        tokensOut: 400,
      },
      {
        model: "claude",
        runs: 1,
        failures: 0,
        avgMs: 350,
        costUsd: 0.025,
        tokensIn: 200,
        tokensOut: 100,
      },
    ],
    byTaskType: [
      { taskType: "chat", runs: 2, failures: 1, avgMs: 200, },
      { taskType: "harnessCode", runs: 1, failures: 0, avgMs: 350, },
    ],
    byPattern: [],
    toolingGaps: [],
    ...overrides,
  });

  const header = "{bold}Stats{/bold}  {bold}Runs:{/bold} 3  {bold}Failures:{/bold} 1  {bold}Cost:{/bold} $0.1250";

  it("pads cost to four decimals and includes By model and By type lines", () => {
    expect(formatStats(makeStats(),),).toBe(
      [
        header,
        "{bold}By model:{/bold} gpt-4o=2, claude=1",
        "{bold}By type:{/bold} chat=2, harnessCode=1",
      ].join("\n",),
    );
  });

  it("omits both breakdown lines when there are no rows", () => {
    expect(formatStats(makeStats({ byModel: [], byTaskType: [], },),),).toBe(header,);
  });

  it("includes only the non-empty breakdown line", () => {
    expect(formatStats(makeStats({ byModel: [], },),),).toBe(
      [header, "{bold}By type:{/bold} chat=2, harnessCode=1",].join("\n",),
    );
  });
});

describe("formatQueueTurn", () => {
  const turn: QueuedTurn = {
    id: "abcdef1234567890",
    batchId: "batch-1",
    profile: "codex",
    prompt: "secret prompt",
    chatId: "chat-42",
    actorId: "actor-1",
    createdAt: "2026-01-01T00:00:00Z",
    priority: 7,
    status: "queued",
  };

  it("renders profile, status, priority, chat id and short turn id, never the prompt", () => {
    expect(formatQueueTurn(turn,),).toBe(
      "codex  {blue-fg}queued{/blue-fg}  prio 7  chat-42  abcdef12",
    );
  });

  it("escapes blessed markup in untrusted fields", () => {
    expect(formatQueueTurn({ ...turn, profile: "a{b}", chatId: "c{d}", },),).toBe(
      "a{open}b{close}  {blue-fg}queued{/blue-fg}  prio 7  c{open}d{close}  abcdef12",
    );
  });
});

describe("formatSettingsSummary", () => {
  it("renders off switches and an em dash when repoAccess is absent", () => {
    expect(formatSettingsSummary({ enabled: false, profiles: [], },),).toBe(
      "{bold}Harness settings{/bold}  enabled off  repoAccess —",
    );
  });

  it("renders on and off repoAccess explicitly", () => {
    expect(formatSettingsSummary({ enabled: true, profiles: [], repoAccessEnabled: true, },),).toBe(
      "{bold}Harness settings{/bold}  enabled on  repoAccess on",
    );

    expect(formatSettingsSummary({ enabled: true, profiles: [], repoAccessEnabled: false, },),).toBe(
      "{bold}Harness settings{/bold}  enabled on  repoAccess off",
    );
  });
});

describe("formatSettingsProfile", () => {
  const profile: HarnessSettingsView["profiles"][number] = {
    name: "codex",
    flavor: "omp",
    transport: "acp",
    usageClasses: [],
    subscriptionBacked: false,
    noteKey: "harness.tos.note.openai",
    tosGrayzoneAcknowledged: false,
    availability: { available: true, version: null, },
  };

  it("marks an unacknowledged profile as pending", () => {
    expect(formatSettingsProfile(profile,),).toBe(
      "codex  omp  ToS {red-fg}pending{/red-fg}  harness.tos.note.openai",
    );
  });

  it("marks an acknowledged profile green and escapes markup", () => {
    expect(formatSettingsProfile({
      ...profile,
      name: "a{b}",
      tosGrayzoneAcknowledged: true,
      noteKey: "note{close}",
    },),).toBe(
      "a{open}b{close}  omp  ToS {green-fg}ack{/green-fg}  note{open}close{close}",
    );
  });
});

describe("formatRunFiles", () => {
  it("renders the listed path header plus file and directory rows", () => {
    const files: SandboxFiles = {
      root: ".",
      path: "src",
      entries: [
        { name: "main.ts", path: "src/main.ts", type: "file", size: 128, mtimeMs: 0, },
        { name: "lib", path: "src/lib", type: "dir", size: 0, mtimeMs: 0, },
      ],
    };

    expect(formatRunFiles(files,),).toBe(
      [
        "{bold}Run files{/bold} /src",
        "  main.ts  128b",
        "/ lib  dir",
      ].join("\n",),
    );
  });

  it("escapes markup in names and paths and handles an empty root listing", () => {
    expect(formatRunFiles({ root: ".", path: "", entries: [], },),).toBe(
      "{bold}Run files{/bold} /",
    );

    expect(formatRunFiles({
      root: ".",
      path: "a{b}",
      entries: [{ name: "c{d}.ts", path: "a{b}/c{d}.ts", type: "file", size: 3, mtimeMs: 0, },],
    },),).toBe(
      [
        "{bold}Run files{/bold} /a{open}b{close}",
        "  c{open}d{close}.ts  3b",
      ].join("\n",),
    );
  });
});
