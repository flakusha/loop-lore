// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the pure terminal WS protocol helpers not exercised by
 * terminal-ws.test.ts: PTY geometry clamps, loopback classification, and
 * server control-frame encoding.
 */

import { describe, expect, test, } from "bun:test";
import { clampDimension, isLocalhostHost, terminalFrameText, } from "./terminal-ws-protocol";

describe("clampDimension", () => {
  test("passes in-range integers through", () => {
    expect(clampDimension(80, 10, 500, 24,),).toBe(80,);
    expect(clampDimension(10, 10, 500, 24,),).toBe(10,);
    expect(clampDimension(500, 10, 500, 24,),).toBe(500,);
  });

  test("falls back for out-of-range values", () => {
    expect(clampDimension(9, 10, 500, 24,),).toBe(24,);
    expect(clampDimension(501, 10, 500, 24,),).toBe(24,);
    expect(clampDimension(-3, 10, 500, 24,),).toBe(24,);
  });

  test("falls back for non-integers and NaN", () => {
    expect(clampDimension(80.5, 10, 500, 24,),).toBe(24,);
    expect(clampDimension(Number.NaN, 10, 500, 24,),).toBe(24,);
  });
});

describe("isLocalhostHost", () => {
  test("accepts loopback addresses and names", () => {
    expect(isLocalhostHost("localhost",),).toBe(true,);
    expect(isLocalhostHost("127.0.0.1",),).toBe(true,);
    expect(isLocalhostHost("::1",),).toBe(true,);
    expect(isLocalhostHost("0.0.0.0",),).toBe(true,);
  });

  test("is case-insensitive and strips bracket notation", () => {
    expect(isLocalhostHost("LOCALHOST",),).toBe(true,);
    expect(isLocalhostHost("[::1]",),).toBe(true,);
    expect(isLocalhostHost("[127.0.0.1]",),).toBe(true,);
  });

  test("rejects non-loopback hosts and lookalikes", () => {
    expect(isLocalhostHost("example.com",),).toBe(false,);
    expect(isLocalhostHost("localhost.evil.com",),).toBe(false,);
    expect(isLocalhostHost("127.0.0.2",),).toBe(false,);
    expect(isLocalhostHost("::2",),).toBe(false,);
    expect(isLocalhostHost("",),).toBe(false,);
  });
});

describe("terminalFrameText", () => {
  test("encodes an exit frame with its code", () => {
    expect(terminalFrameText({ type: "exit", code: 0, },),).toBe('{"type":"exit","code":0}',);
  });

  test("encodes an error frame with its message", () => {
    expect(terminalFrameText({ type: "error", message: "denied", },),).toBe(
      '{"type":"error","message":"denied"}',
    );
  });

  test("omits absent optional fields", () => {
    const bare = terminalFrameText({ type: "exit", },);
    expect(bare,).not.toContain("code",);
    expect(bare,).not.toContain("message",);
  });
});
