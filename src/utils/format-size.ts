// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Format a byte count as a short human-readable size.
 * @param bytes - size in bytes
 * @returns the size as `B`, `KB`, `MB`, `GB`, or `TB` with one decimal above
 * bytes; invalid or negative sizes render as an em dash
 */
export function formatSize(bytes: number,): string {
  if (!Number.isFinite(bytes,) || bytes < 0) { return "—"; }
  if (bytes < 1024) { return `${bytes} B`; }
  if (bytes < 1_048_576) { return `${(bytes / 1024).toFixed(1,)} KB`; }
  if (bytes < 1_073_741_824) { return `${(bytes / 1_048_576).toFixed(1,)} MB`; }
  if (bytes < 1_099_511_627_776) { return `${(bytes / 1_073_741_824).toFixed(1,)} GB`; }
  return `${(bytes / 1_099_511_627_776).toFixed(1,)} TB`;
}
