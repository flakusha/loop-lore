// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { extractiveSummarize, } from "./context-compactor";
import { llmSummarizer, } from "./summary-compaction-llm";

const SEGMENTS = ["alpha opens the story", "beta raises the stakes", "gamma turns the tide",];

describe("llmSummarizer", () => {
  test("degrades to the extractive fallback on a partial config", async () => {
    // No prompt section and no usable db handle: the aux call cannot
    // succeed, so the summarizer must fall back instead of throwing
    // (a throw here previously aborted generation before tracking).
    const summarize = llmSummarizer({} as Config, {} as Kysely<DB>,);

    await expect(summarize(SEGMENTS,),).resolves.toBe(extractiveSummarize(SEGMENTS,),);
  });

  test("degrades to the extractive fallback when the aux role is general", async () => {
    const config = { prompt: { compactionModelRole: "general", }, } as unknown as Config;
    const summarize = llmSummarizer(config, {} as Kysely<DB>,);

    await expect(summarize(SEGMENTS,),).resolves.toBe(extractiveSummarize(SEGMENTS,),);
  });
});
