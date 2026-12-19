// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import {
  characterDuplicatePrefill,
  duplicateCharacterCommand,
  prefillComposer,
} from "./character-duplicate";

interface FakeComposer {
  value: string;
  focused: boolean;
  events: Event[];
  focus: () => void;
  dispatchEvent: (event: Event,) => boolean;
}

function fakeDocument(composer: FakeComposer | null,) {
  return {
    querySelector: (selector: string,) => (selector === "[data-testid=message-input]" ? composer : null),
  } as unknown as Document;
}

function fakeComposer(): FakeComposer {
  return {
    value: "",
    focused: false,
    events: [],
    focus() {
      this.focused = true;
    },
    dispatchEvent(event: Event,) {
      this.events.push(event,);
      return true;
    },
  };
}

describe("duplicateCharacterCommand", () => {
  it("builds the existing /duplicate command with a trailing space", () => {
    expect(duplicateCharacterCommand("actor-1",),).toBe("/duplicate character actor-1 ",);
  });
});

describe("prefillComposer", () => {
  it("writes the text, focuses, and dispatches an input event", () => {
    const composer = fakeComposer();
    expect(prefillComposer("/duplicate character a1 ", fakeDocument(composer,),),).toBe(true,);
    expect(composer.value,).toBe("/duplicate character a1 ",);
    expect(composer.focused,).toBe(true,);
    expect(composer.events.map((e,) => e.type),).toEqual(["input",],);
  });

  it("returns false without touching anything when the composer is absent", () => {
    expect(prefillComposer("/duplicate character a1 ", fakeDocument(null,),),).toBe(false,);
  });
});

describe("characterDuplicatePrefill", () => {
  it("prefills the duplicate command for a character id", () => {
    const composer = fakeComposer();
    const state = characterDuplicatePrefill();
    const realDocument = globalThis.document;
    globalThis.document = fakeDocument(composer,);
    try {
      expect(state.prefillDuplicate("actor-9",),).toBe(true,);
    } finally {
      globalThis.document = realDocument;
    }

    expect(composer.value,).toBe("/duplicate character actor-9 ",);
  });

  it("no-ops on an empty character id", () => {
    const state = characterDuplicatePrefill();
    expect(state.prefillDuplicate("",),).toBe(false,);
  });
});
