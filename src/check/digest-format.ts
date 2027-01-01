// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Compact human-readable summary of one digest for `lolo harness check report`. */
import type { CheckDigest, } from "./digest";

/** Format a check digest as compact text lines. */
export function formatCheckDigestText(digest: CheckDigest,): string {
  const { source, counts, } = digest;
  const where = [
    source.worktree ?? "unknown worktree",
    source.branch ? `branch ${source.branch}` : null,
    source.head ? `head ${source.head}` : null,
    source.gitDirty ? "dirty tree" : null,
  ].filter(Boolean,).join(" ",);

  const lines = [
    `check report ${digest.status}: ${where}`,
    `run ${source.runId ?? "unknown"}${source.reportedAt ? ` at ${source.reportedAt}` : ""}`,
    `total ${counts.total} | passed ${counts.passed} | skipped ${counts.skipped} | advisory ${counts.advisory} | failed ${counts.failed}`,
  ];

  if (digest.failedGateIds.length === 0) {
    lines.push("failed gates: none",);
  } else {
    lines.push(
      `failed gates: ${digest.failedGateIds.join(", ",)}${digest.truncated ? " (truncated)" : ""}`,
    );

    for (const gate of digest.failedGates) {
      const meta = [
        gate.status,
        gate.exitCode !== null ? `exit ${gate.exitCode}` : null,
      ].filter(Boolean,).join(" ",);

      lines.push(`  - ${gate.name} [${meta}]${gate.diagnostic ? `: ${gate.diagnostic}` : ""}`,);
    }
  }

  if (digest.advisoryFailures.length > 0) {
    lines.push(`advisory failures: ${digest.advisoryFailures.join(", ",)}`,);
  }

  return lines.join("\n",);
}
