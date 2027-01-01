// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Naming assertions for the extracted /inspect trace module. */
import { describe, expect, it, } from "bun:test";
import { dispatchInspectTrace, setFetch, } from "./inspect-commands-trace";

describe("inspect-commands-trace exports", () => {
  it("exposes the moved trace cluster and transport seam", () => {
    expect(typeof dispatchInspectTrace,).toBe("function",);
    expect(typeof setFetch,).toBe("function",);
  });
});
