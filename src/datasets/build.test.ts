// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { buildSftDataset, computeDatasetFingerprint, type DatasetSourceMessage, validateDatasetExport, } from "./build";
import {
  DatasetValidationError,
  ENCRYPTED_PLACEHOLDER,
  parseSftJsonl,
  serializeSftJsonl,
  type SftRow,
  validateSftRow,
} from "./types";

function source(
  overrides: Partial<DatasetSourceMessage> & { id: string; role: string; content: string; created_at: string },
): DatasetSourceMessage {
  return {
    status: "confirmed",
    visibility: "visible",
    content_type: "text",
    ...overrides,
  };
}

describe("buildSftDataset", () => {
  test("keeps only visible confirmed user/assistant/character rows and excludes internal/empty/placeholder rows", () => {
    const messages: DatasetSourceMessage[] = [
      source({ id: "sys-1", role: "system", content: "system prompt", created_at: "2026-01-01 00:00:00", },),
      source({ id: "u1", role: "user", content: "Hello", created_at: "2026-01-01 00:00:01", },),
      source({
        id: "tool-1",
        role: "assistant",
        content: "tool output",
        created_at: "2026-01-01 00:00:01.5",
        content_type: "tool_result",
      },),
      source({ id: "a1", role: "assistant", content: "Hi there", created_at: "2026-01-01 00:00:02", },),
      source({ id: "u2", role: "user", content: "Second question", created_at: "2026-01-01 00:00:03", },),
      source({ id: "a2", role: "character", content: "Character answer", created_at: "2026-01-01 00:00:04", },),
      source({
        id: "hidden-u",
        role: "user",
        content: "Hidden question",
        created_at: "2026-01-01 00:00:05",
        visibility: "hidden_by_user",
      },),
      source({
        id: "hidden-a",
        role: "assistant",
        content: "Hidden answer",
        created_at: "2026-01-01 00:00:06",
        visibility: "hidden_by_moderator",
      },),
      source({
        id: "pending-u",
        role: "user",
        content: "Unconfirmed question",
        created_at: "2026-01-01 00:00:07",
        status: "sending",
      },),
      source({
        id: "pending-a",
        role: "assistant",
        content: "Unconfirmed answer",
        created_at: "2026-01-01 00:00:08",
      },),
      source({ id: "u3", role: "user", content: "Third question", created_at: "2026-01-01 00:00:09", },),
      source({ id: "a3", role: "assistant", content: "Third answer", created_at: "2026-01-01 00:00:10", },),
      source({ id: "u4", role: "user", content: "Fourth question", created_at: "2026-01-01 00:00:11", },),
      source({ id: "empty-a", role: "assistant", content: "   ", created_at: "2026-01-01 00:00:12", },),
      source({ id: "u5", role: "user", content: "Fifth question", created_at: "2026-01-01 00:00:13", },),
      source({
        id: "encrypted-a",
        role: "assistant",
        content: ENCRYPTED_PLACEHOLDER,
        created_at: "2026-01-01 00:00:14",
      },),
    ];

    const { manifest, rows, } = buildSftDataset("chat-1", messages,);

    expect(rows,).toHaveLength(3,);
    expect(rows.map((row,) => row.messages),).toEqual([
      [
        { role: "user", content: "Hello", },
        { role: "assistant", content: "Hi there", },
      ],
      [
        { role: "user", content: "Second question", },
        { role: "assistant", content: "Character answer", },
      ],
      [
        { role: "user", content: "Third question", },
        { role: "assistant", content: "Third answer", },
      ],
    ],);

    expect(rows.map((row,) => row.source.messageIds),).toEqual([
      ["u1", "a1",],
      ["u2", "a2",],
      ["u3", "a3",],
    ],);

    for (const row of rows) {
      expect(row.type,).toBe("sft",);
      expect(row.source.chatId,).toBe("chat-1",);
      expect(row.id,).toMatch(/^sft_[0-9a-f]{32}$/,);
    }

    expect(manifest.rowCount,).toBe(3,);
    expect(manifest.chatId,).toBe("chat-1",);
    expect(manifest.fingerprint,).toMatch(/^[0-9a-f]{64}$/,);

    const serialized = serializeSftJsonl(rows,);
    expect(serialized,).not.toContain("system prompt",);
    expect(serialized,).not.toContain("tool output",);
    expect(serialized,).not.toContain("Hidden",);
    expect(serialized,).not.toContain("Unconfirmed",);
    expect(serialized,).not.toContain(ENCRYPTED_PLACEHOLDER,);
  });

  test("is deterministic across repeated builds and shuffled input order", () => {
    const messages: DatasetSourceMessage[] = [
      source({ id: "u1", role: "user", content: "A", created_at: "2026-01-01 00:00:01", },),
      source({ id: "a1", role: "assistant", content: "B", created_at: "2026-01-01 00:00:02", },),
      source({ id: "u2", role: "user", content: "C", created_at: "2026-01-01 00:00:03", },),
      source({ id: "a2", role: "assistant", content: "D", created_at: "2026-01-01 00:00:04", },),
    ];

    const first = buildSftDataset("chat-1", messages,);
    const second = buildSftDataset("chat-1", messages,);
    const reversed = buildSftDataset("chat-1", [...messages,].reverse(),);

    expect(second,).toEqual(first,);
    expect(reversed,).toEqual(first,);
    expect(second.manifest.fingerprint,).toBe(first.manifest.fingerprint,);
    expect(rowsOf(reversed,),).toEqual(rowsOf(first,),);
    expect(first.rows.map((row,) => row.messages[0]?.content),).toEqual(["A", "C",],);
  });

  test("fingerprint is stable for identical content but changes when a row changes", () => {
    const base: DatasetSourceMessage[] = [
      source({ id: "u1", role: "user", content: "Hello", created_at: "2026-01-01 00:00:01", },),
      source({ id: "a1", role: "assistant", content: "World", created_at: "2026-01-01 00:00:02", },),
    ];

    const changed: DatasetSourceMessage[] = [
      base[0]!,
      source({ id: "a1", role: "assistant", content: "Changed", created_at: "2026-01-01 00:00:02", },),
    ];

    const first = buildSftDataset("chat-1", base,);
    const second = buildSftDataset("chat-1", base,);
    const third = buildSftDataset("chat-1", changed,);

    expect(second.manifest.fingerprint,).toBe(first.manifest.fingerprint,);
    expect(third.manifest.fingerprint,).not.toBe(first.manifest.fingerprint,);
    expect(computeDatasetFingerprint("chat-1", first.rows,),).toBe(first.manifest.fingerprint,);
  });
});

function rowsOf(dataset: { rows: SftRow[] },): SftRow[] {
  return dataset.rows;
}

describe("SFT JSONL contract", () => {
  test("round-trips serialized JSONL and validates a matching manifest", () => {
    const messages: DatasetSourceMessage[] = [
      source({ id: "u1", role: "user", content: "line1\nline2", created_at: "2026-01-01 00:00:01", },),
      source({ id: "a1", role: "assistant", content: "reply", created_at: "2026-01-01 00:00:02", },),
    ];

    const { manifest, rows, } = buildSftDataset("chat-1", messages,);
    const jsonl = serializeSftJsonl(rows,);

    expect(jsonl.endsWith("\n",),).toBe(true,);
    expect(parseSftJsonl(jsonl,),).toEqual(rows,);
    expect(validateDatasetExport(manifest, rows,),).toEqual({ manifest, rows, },);

    const parsedRows = parseSftJsonl(jsonl,);
    expect(validateDatasetExport(manifest, parsedRows,).manifest.fingerprint,).toBe(manifest.fingerprint,);
  });

  test("rejects unknown fields, malformed JSON, duplicate ids, and fingerprint mismatches", () => {
    const messages: DatasetSourceMessage[] = [
      source({ id: "u1", role: "user", content: "Hello", created_at: "2026-01-01 00:00:01", },),
      source({ id: "a1", role: "assistant", content: "World", created_at: "2026-01-01 00:00:02", },),
    ];

    const { manifest, rows, } = buildSftDataset("chat-1", messages,);
    const row = rows[0]!;

    expect(() => validateSftRow({ ...row, extra: true, },)).toThrow(DatasetValidationError,);
    expect(() => parseSftJsonl("{not json}\n",)).toThrow(DatasetValidationError,);
    expect(() => parseSftJsonl(`${JSON.stringify({ ...row, extra: true, },)}\n`,)).toThrow(
      DatasetValidationError,
    );

    expect(() => parseSftJsonl(`${JSON.stringify(row,)}\n\n`,)).toThrow(DatasetValidationError,);
    expect(() => parseSftJsonl(`${JSON.stringify(row,)}\n${JSON.stringify(row,)}\n`,)).toThrow(
      DatasetValidationError,
    );

    expect(() => validateSftRow({ ...row, source: { ...row.source, extra: "x", }, },)).toThrow(DatasetValidationError,);
    expect(() =>
      validateSftRow({ ...row, messages: [{ role: "assistant", content: "x", }, { role: "user", content: "y", },], },)
    ).toThrow(DatasetValidationError,);

    expect(() => validateDatasetExport({ ...manifest, fingerprint: "0".repeat(64,), }, rows,)).toThrow(
      DatasetValidationError,
    );

    expect(() => validateDatasetExport({ ...manifest, rowCount: 2, }, rows,)).toThrow(DatasetValidationError,);
    expect(() => validateDatasetExport({ ...manifest, extra: 1, }, rows,)).toThrow(DatasetValidationError,);
  });
});
