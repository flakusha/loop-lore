// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { pruneFinishedJobs, } from "./job-prune";

interface Job {
  completedAt: number | null;
}

const completedAtMs = (job: Job,) => job.completedAt;

describe("pruneFinishedJobs", () => {
  test("TTL boundary is strict and uses the injected clock", () => {
    const now = new Date(1_000_000,);
    const jobs = new Map<string, Job>([
      ["expired", { completedAt: 989_999, },],
      ["boundary", { completedAt: 990_000, },],
      ["fresh", { completedAt: 995_000, },],
      ["live", { completedAt: null, },],
    ],);

    pruneFinishedJobs(jobs, completedAtMs, { ttlMs: 10_000, maxJobs: 10, }, now,);

    expect([...jobs.keys(),],).toEqual(["boundary", "fresh", "live",],);
  });

  test("cap evicts the oldest finished job first and keeps live jobs", () => {
    const jobs = new Map<string, Job>([
      ["live-1", { completedAt: null, },],
      ["done-100", { completedAt: 100, },],
      ["done-200", { completedAt: 200, },],
      ["live-2", { completedAt: null, },],
    ],);

    const opts = { ttlMs: 1_000_000, maxJobs: 3, };

    pruneFinishedJobs(jobs, completedAtMs, opts, new Date(0,),);
    expect([...jobs.keys(),],).toEqual(["live-1", "done-200", "live-2",],);

    // Inserted last, but finished earlier than done-200: evicted next.
    jobs.set("done-150", { completedAt: 150, },);
    pruneFinishedJobs(jobs, completedAtMs, opts, new Date(0,),);
    expect([...jobs.keys(),],).toEqual(["live-1", "done-200", "live-2",],);
  });

  test("all-live map over the cap is a no-op", () => {
    const jobs = new Map<string, Job>([
      ["a", { completedAt: null, },],
      ["b", { completedAt: null, },],
      ["c", { completedAt: null, },],
    ],);

    pruneFinishedJobs(jobs, completedAtMs, { ttlMs: 1, maxJobs: 1, }, new Date(1_000_000,),);

    expect([...jobs.keys(),],).toEqual(["a", "b", "c",],);
  });
});
