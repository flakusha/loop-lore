// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for generation/routing/media-history.ts — performed-history
 * ordering for media failover (autorouting Slice 11). Failure-dominated
 * providers deprioritize but are never excluded; the all-unhealthy case
 * keeps the caller's original order; expired events stop counting.
 */
import { describe, expect, test, } from "bun:test";
import { MediaPerformedHistory, } from "./media-history";

const names = (candidates: readonly { name: string }[],): string[] => candidates.map((c,) => c.name);

describe("MediaPerformedHistory", () => {
  test("failure-dominated provider deprioritizes behind healthy ones, order otherwise stable", () => {
    const history = new MediaPerformedHistory();
    history.record({ kind: "image", provider: "gen-a", ok: false, },);
    history.record({ kind: "image", provider: "gen-a", ok: false, },);

    const ordered = history.order(
      [{ name: "gen-a", }, { name: "gen-b", }, { name: "gen-c", },],
      "image",
      (c,) => ({ provider: c.name, }),
    );

    expect(names(ordered,),).toEqual(["gen-b", "gen-c", "gen-a",],);
  });

  test("all-unhealthy candidates keep original order (never excluded)", () => {
    const history = new MediaPerformedHistory();
    history.record({ kind: "video", provider: "box-a", ok: false, },);
    history.record({ kind: "video", provider: "box-b", ok: false, },);

    const ordered = history.order(
      [{ name: "box-a", }, { name: "box-b", },],
      "video",
      (c,) => ({ provider: c.name, }),
    );

    expect(names(ordered,),).toEqual(["box-a", "box-b",],);
  });

  test("recent success cancels failure-domination; kinds do not share history", () => {
    const history = new MediaPerformedHistory();
    history.record({ kind: "image", provider: "gen-a", ok: false, },);
    history.record({ kind: "image", provider: "gen-a", ok: true, },);
    history.record({ kind: "image", provider: "gen-a", ok: true, },);

    const ordered = history.order(
      [{ name: "gen-a", }, { name: "gen-b", },],
      "image",
      (c,) => ({ provider: c.name, }),
    );

    expect(names(ordered,),).toEqual(["gen-a", "gen-b",],);

    // The same provider name under the video kind has no history.
    expect(history.health({ kind: "video", provider: "gen-a", },),).toEqual({ successes: 0, failures: 0, },);
  });

  test("expired failures stop deprioritizing (rolling window, lazy expiry)", () => {
    let now = 1_000_000;
    const history = new MediaPerformedHistory(() => now);
    history.record({ kind: "image", provider: "gen-a", ok: false, },);

    now += 600_001; // past the 10-minute window

    const ordered = history.order(
      [{ name: "gen-a", }, { name: "gen-b", },],
      "image",
      (c,) => ({ provider: c.name, }),
    );

    expect(names(ordered,),).toEqual(["gen-a", "gen-b",],);
    expect(history.health({ kind: "image", provider: "gen-a", },),).toEqual({ successes: 0, failures: 0, },);
  });
});
