// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import path from "node:path";

export const DEFAULT_MAX_BYTES = 1024 * 1024;

const TEXT_EXTENSIONS: Record<string, true> = {
  ".txt": true,
  ".text": true,
  ".md": true,
  ".markdown": true,
  ".rst": true,
  ".json": true,
  ".jsonl": true,
  ".ndjson": true,
  ".csv": true,
  ".tsv": true,
  ".yaml": true,
  ".yml": true,
  ".toml": true,
  ".ini": true,
  ".cfg": true,
  ".log": true,
  ".xml": true,
  ".html": true,
  ".htm": true,
  ".css": true,
  ".js": true,
  ".ts": true,
  ".sql": true,
};

const TEXT_APPLICATION_MIMES: Record<string, true> = {
  "application/json": true,
  "application/x-ndjson": true,
  "application/xml": true,
  "application/javascript": true,
  "application/x-javascript": true,
  "application/yaml": true,
  "application/x-yaml": true,
  "application/toml": true,
  "application/sql": true,
};

export function textValue(value: unknown,): string | null {
  if (typeof value !== "string") { return null; }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

export function isAllowedTextType(filePath: string, mimeType: string | null,): boolean {
  const ext = path.extname(filePath,).toLowerCase();
  if (!mimeType) { return TEXT_EXTENSIONS[ext] === true; }
  const normalized = mimeType.split(";",)[0]!.trim().toLowerCase();
  if (!normalized) { return TEXT_EXTENSIONS[ext] === true; }
  if (normalized === "application/octet-stream") { return TEXT_EXTENSIONS[ext] === true; }
  const textMime = normalized.startsWith("text/",) ||
    normalized.endsWith("+json",) || normalized.endsWith("+xml",) ||
    TEXT_APPLICATION_MIMES[normalized] === true;

  if (!textMime) { return false; }
  return ext === "" || TEXT_EXTENSIONS[ext] === true;
}
