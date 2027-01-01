// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { TOOL_CATALOG_HASH, } from "../../harness/tool-catalog";
import {
  buildQualityMetadata,
  layerTraceFromAssembly,
  MAX_PERSISTED_SECTIONS,
  QUALITY_METADATA_KEY,
  qualityMetricsJson,
} from "./metadata";

describe("metadata", () => {
  test("QUALITY_METADATA_KEY is quality", () => {
    expect(QUALITY_METADATA_KEY,).toBe("quality",);
  });

  test("buildQualityMetadata wraps the metrics under the quality key", () => {
    const doc = buildQualityMetadata({
      repetitionRate: 0.5,
      finishReason: "stop",
    },);

    const parsed = JSON.parse(doc,) as {
      quality: { repetitionRate: number; finishReason: string };
      tool_catalog: { tool_catalog_version: string; tool_catalog_hash: string };
    };

    expect(parsed.quality.repetitionRate,).toBe(0.5,);
    expect(parsed.quality.finishReason,).toBe("stop",);
    expect(parsed.tool_catalog.tool_catalog_hash,).toBe(TOOL_CATALOG_HASH,);
  });

  test("provenance and layer trace round-trip; absent when omitted", () => {
    const layerTrace = layerTraceFromAssembly(
      [{ name: "lore", chars: 10, tokens: 3, dropped: false, },],
      { droppedTokens: 5, droppedSections: ["lore",], compacted: true, compactedTokens: 9, summary: "SECRET SUMMARY", },
    );

    const doc = buildQualityMetadata({
      repetitionRate: 0.1,
      finishReason: "stop",
      presetName: "Wave2 Preset",
      insertKind: "director",
      layerTrace,
    },);

    const parsed = JSON.parse(doc,) as { quality: Record<string, unknown> };
    expect(parsed.quality.presetName,).toBe("Wave2 Preset",);
    expect(parsed.quality.insertKind,).toBe("director",);
    expect(parsed.quality.layerTrace,).toEqual(layerTrace,);
    // Counts only: the compaction summary text must never persist.
    expect(doc,).not.toContain("SECRET SUMMARY",);

    const bare = JSON.parse(buildQualityMetadata({ repetitionRate: 0, finishReason: "stop", },),) as {
      quality: Record<string, unknown>;
    };

    expect(bare.quality,).not.toHaveProperty("presetName",);
    expect(bare.quality,).not.toHaveProperty("insertKind",);
    expect(bare.quality,).not.toHaveProperty("layerTrace",);
  });

  test("layerTraceFromAssembly caps sections and dropped names, flags truncation", () => {
    const sections = Array.from({ length: MAX_PERSISTED_SECTIONS + 6, }, (_, i,) => ({
      name: `s${i}`,
      chars: i,
      tokens: i,
      dropped: i % 2 === 0,
    }),);

    const droppedSections = Array.from({ length: MAX_PERSISTED_SECTIONS + 3, }, (_, i,) => `d${i}`,);
    const trace = layerTraceFromAssembly(sections, {
      droppedTokens: 1,
      droppedSections,
      compacted: false,
      compactedTokens: 0,
    },);

    expect(trace.sections,).toHaveLength(MAX_PERSISTED_SECTIONS,);
    expect(trace.truncated,).toBe(true,);
    expect(trace.compression?.droppedSections,).toHaveLength(MAX_PERSISTED_SECTIONS,);
    expect(trace.compression?.overBudgetTokens,).toBeUndefined();

    const small = layerTraceFromAssembly(sections.slice(0, 2,),);
    expect(small.truncated,).toBeUndefined();
    expect(small.compression,).toBeUndefined();
  });

  test("qualityMetricsJson round-trips the metrics", () => {
    const json = qualityMetricsJson({ repetitionRate: 0.25, finishReason: "length", },);
    expect(JSON.parse(json,),).toEqual({ repetitionRate: 0.25, finishReason: "length", },);
  });
});
