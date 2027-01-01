// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Naming/wiring assertions for the chat-settings format helpers module. */
import { describe, expect, it, } from "bun:test";
import {
  confirmed,
  field,
  numberedRows,
  parseIsoInstant,
  report,
  resolveRow,
  summaryLines,
} from "./chat-settings-format";

describe("chat-settings-format exports", () => {
  it("exposes the shared helpers extracted from chat-settings-commands", () => {
    expect(typeof report,).toBe("function",);
    expect(typeof parseIsoInstant,).toBe("function",);
    expect(typeof confirmed,).toBe("function",);
    expect(typeof field,).toBe("function",);
    expect(typeof numberedRows,).toBe("function",);
    expect(typeof resolveRow,).toBe("function",);
    expect(typeof summaryLines,).toBe("function",);
  });

  it("behaves on the moved pure helpers", () => {
    expect(confirmed(["a", "confirm",],),).toBe(true,);
    expect(confirmed(["a",],),).toBe(false,);
    expect(field({ id: "r1", }, "id",),).toBe("r1",);
    expect(numberedRows([{ id: "r1", },], (r,) => String(r.id,),),).toBe("1. r1",);
    expect(resolveRow([{ id: "r1", },], "1", "id",),).toEqual({ id: "r1", },);
    expect(summaryLines({ a: 1, nested: { b: 2, }, },),).toBe("a: 1",);
  });
});
