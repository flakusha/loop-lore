// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { listAudioTtsVoices, } from "./engine";

describe("listAudioTtsVoices", () => {
  test("fails closed with an empty list when no Honkbox TTS endpoint is registered", async () => {
    expect(await listAudioTtsVoices(),).toEqual([],);
  });
});
