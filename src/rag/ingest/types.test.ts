// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { expect, test, } from "bun:test";
import type { RagSourceKind, } from "./types";

// Compile-time guard (enforced by tsgo): the "note" kind was dropped by
// operator ruling RQ-2 and must never re-enter the union; free-text notes
// ride the "manual" upload path instead.
type NoteKindAbsent = "note" extends RagSourceKind ? false : true;
const noteAbsent: NoteKindAbsent = true;

test("RagSourceKind has no note member", () => {
  expect(noteAbsent,).toBe(true,);
  const kinds: RagSourceKind[] = ["openwebui_knowledge", "asset_text", "manual",];
  expect(kinds,).not.toContain("note",);
});
