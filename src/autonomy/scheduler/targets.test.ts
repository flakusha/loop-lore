// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { aggregate, describe as describeOutcome, } from "./targets";

describe("aggregate", () => {
  test("sums dispatched work across targets", () => {
    expect(aggregate([{ dispatched: 2, }, { dispatched: 3, },],),).toEqual({ dispatched: 5, },);
  });

  test("a skip never aborts the tick or hides dispatched work", () => {
    expect(
      aggregate([{ skipped: "jitter", }, { dispatched: 2, }, { skipped: "budget", },],),
    ).toEqual({ dispatched: 2, },);
  });

  test("reports dispatched zero when a target ran but did nothing", () => {
    expect(aggregate([{ skipped: "paused", }, { dispatched: 0, },],),).toEqual({ dispatched: 0, },);
  });

  test("reports the first skip reason when every target skipped", () => {
    expect(aggregate([{ skipped: "paused", }, { skipped: "budget", },],),).toEqual({ skipped: "paused", },);
  });

  test("throws when no target produced a result", () => {
    expect(() => aggregate([],)).toThrow("no dispatch target produced a result",);
  });
});

describe("describeOutcome", () => {
  test("formats resolved and skipped outcomes as stable tokens", () => {
    expect(describeOutcome({ dispatched: 0, },),).toBe("dispatched:0",);
    expect(describeOutcome({ dispatched: 4, },),).toBe("dispatched:4",);
    expect(describeOutcome({ skipped: "kill_switch", },),).toBe("skipped:kill_switch",);
  });
});
