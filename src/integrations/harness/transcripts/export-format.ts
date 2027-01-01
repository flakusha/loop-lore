// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Bounded JSONL/Markdown serialization for normalized transcript exports. */
import { safeJsonStringify, } from "../../../utils";
import { redactUnknown, } from "./redaction";
import type {
  ExportedSessionMeta,
  ExportLineage,
  ExternalSessionRef,
  NormalizedExternalTranscript,
  NormalizedExternalTurn,
} from "./types";

const REDACT = { redactSecrets: true, redactAbsoluteHomePaths: true, } as const;

export interface ExportMember {
  ref: ExternalSessionRef;
  transcript: NormalizedExternalTranscript;
}

export interface BoundedSink {
  parts: string[];
  bytes: number;
  maxBytes: number;
  truncated: boolean;
}

export function newSink(maxBytes: number,): BoundedSink {
  return { parts: [], bytes: 0, maxBytes, truncated: false, };
}

function appendBounded(sink: BoundedSink, chunk: string,): boolean {
  if (sink.truncated) { return false; }
  const len = Buffer.byteLength(chunk, "utf8",);
  if (sink.bytes + len <= sink.maxBytes) {
    sink.parts.push(chunk,);
    sink.bytes += len;
    return true;
  }

  sink.truncated = true;
  if (sink.parts.length === 0) {
    const trimmed = chunk.slice(0, Math.max(0, sink.maxBytes,),);
    sink.parts.push(trimmed,);
    sink.bytes = Buffer.byteLength(trimmed, "utf8",);
  }

  return false;
}

function redactedTurn(turn: NormalizedExternalTurn,): NormalizedExternalTurn {
  return redactUnknown(turn, REDACT,) as NormalizedExternalTurn;
}

export function writeJsonl(sink: BoundedSink, metas: ExportedSessionMeta[], members: ExportMember[],): void {
  for (let i = 0; i < members.length; i += 1) {
    const meta = metas[i] as ExportedSessionMeta;
    const member = members[i] as ExportMember;
    const sessionLine = safeJsonStringify({ type: "session", ...meta, },);
    if (!sessionLine.ok) { throw new Error("failed to serialize transcript export",); }
    if (!appendBounded(sink, `${sessionLine.value}\n`,)) { return; }
    for (let index = 0; index < member.transcript.turns.length; index += 1) {
      const turn = redactedTurn(member.transcript.turns[index] as NormalizedExternalTurn,);
      const turnLine = safeJsonStringify({
        type: "turn",
        sessionId: meta.sessionId,
        label: meta.label,
        parentSession: meta.parentSession,
        forkTrigger: meta.forkTrigger,
        turnIndex: index,
        role: turn.rawType,
        timestamp: turn.timestamp,
        text: turn.text,
        thinking: turn.thinking,
        modes: turn.modes,
        toolCalls: turn.toolCalls,
        toolResults: turn.toolResults,
        plans: turn.plans ?? [],
        sourceEventId: turn.sourceEventId,
        parentEventId: turn.parentEventId,
      },);

      if (!turnLine.ok) { throw new Error("failed to serialize transcript export",); }
      if (!appendBounded(sink, `${turnLine.value}\n`,)) { return; }
    }
  }
}

function markdownTurn(turn: NormalizedExternalTurn, index: number,): string {
  const lines: string[] = [
    `### Turn ${index + 1} - ${turn.rawType ?? "turn"}${turn.timestamp ? ` (${turn.timestamp})` : ""}`,
  ];

  if (turn.text) { lines.push("", turn.text,); }
  const thinking = (turn.thinking ?? []).filter(Boolean,);
  if (thinking.length > 0) {
    lines.push("", "**Thinking**", "", ...thinking.flatMap((t,) => ["> " + t.replace(/\n/g, "\n> ",), "",]),);
  }

  for (const call of turn.toolCalls ?? []) {
    lines.push("", `**Tool call** \`${call.name}\` (${call.id})`, "", "```json", call.arguments, "```",);
  }

  for (const result of turn.toolResults ?? []) {
    lines.push(
      "",
      `**Tool result** \`${result.name ?? "tool"}\` (${result.status})`,
      "",
      "```",
      result.content,
      "```",
    );
  }

  return lines.join("\n",) + "\n\n";
}

export function writeMarkdown(
  sink: BoundedSink,
  metas: ExportedSessionMeta[],
  members: ExportMember[],
  lineage: ExportLineage,
): void {
  const root = metas[0];
  appendBounded(
    sink,
    `# Transcript export\n\n- source: ${root?.source ?? "unknown"}\n- session: ${
      root?.sessionId ?? root?.label ?? "unknown"
    }\n- parentSession: ${lineage.parentSession ?? "none"}\n- forkTrigger: ${
      lineage.forkTrigger ?? "none"
    }\n- groupRoot: ${
      lineage.rootSessionId ?? "none"
    }\n- children: ${lineage.children.length}\n- redaction: strict\n\n`,
  );

  for (let i = 0; i < members.length && !sink.truncated; i += 1) {
    const meta = metas[i] as ExportedSessionMeta;
    const member = members[i] as ExportMember;
    const header = `## Session ${meta.label ?? meta.sessionId ?? "unnamed"}\n\n- sessionId: ${
      meta.sessionId ?? "unknown"
    }\n- locatorHash: ${meta.locatorHash}\n- parentSession: ${meta.parentSession ?? "none"}\n- forkTrigger: ${
      meta.forkTrigger ?? "none"
    }\n- format: ${meta.format}\n\n`;

    if (!appendBounded(sink, header,)) { return; }
    for (let index = 0; index < member.transcript.turns.length; index += 1) {
      const turn = redactedTurn(member.transcript.turns[index] as NormalizedExternalTurn,);
      if (!appendBounded(sink, markdownTurn(turn, index,),)) { return; }
    }
  }
}
