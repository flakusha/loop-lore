// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { renderPersonaVoice, } from "./persona-voice";

describe("renderPersonaVoice", () => {
  it("renders name, title and description in one delimited block", () => {
    expect(
      renderPersonaVoice({ name: "Ada", title: "Archivist", description: "Speaks in short sentences.", },),
    ).toBe("[persona voice: Ada]\nTitle: Archivist\nSpeaks in short sentences.\n[/persona voice]",);
  });

  it("omits blank fields", () => {
    expect(renderPersonaVoice({ name: "Ada", title: "  ", description: "Only a description.", },),).toBe(
      "[persona voice: Ada]\nOnly a description.\n[/persona voice]",
    );
  });

  it("returns empty when the persona carries no voice text", () => {
    expect(renderPersonaVoice({ name: "Ada", },),).toBe("",);
    expect(renderPersonaVoice({ name: " ", description: " nobody", },),).toBe("",);
  });
});
