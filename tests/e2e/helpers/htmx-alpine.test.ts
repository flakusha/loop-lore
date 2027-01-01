// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit pins for `trackPageErrors` (TASK-e2e-playwright-harness AC: a
 * deliberately thrown page/console error fails the owning test).
 *
 * The removed `assertNoPageErrors` attached its tracker after the fact and
 * could never observe the errors it claimed to assert on; these tests pin
 * the replacement contract instead: wire the tracker in before the
 * interaction, then `tracker.assert()`.
 */
import type { Page, } from "@playwright/test";
import { describe, expect, test, } from "bun:test";
import { EventEmitter, } from "node:events";
import { trackPageErrors, } from "./htmx-alpine";

function fakePage(): { emitter: EventEmitter; page: Page } {
  const emitter = new EventEmitter();
  // Unchecked cast: the stub only implements the on/off surface the helper uses.
  return { emitter, page: emitter as unknown as Page, };
}

function consoleError(text: string, url = "",) {
  return {
    type: () => "error",
    text: () => text,
    location: () => ({ url, }),
  };
}

describe("trackPageErrors", () => {
  test("a pageerror fails assert() with the error message", () => {
    const fake = fakePage();
    const tracker = trackPageErrors(fake.page,);
    fake.emitter.emit("pageerror", new Error("boom",),);
    expect(() => tracker.assert()).toThrow(/pageerror: boom/,);
    tracker.detach();
  });

  test("a console.error fails assert()", () => {
    const fake = fakePage();
    const tracker = trackPageErrors(fake.page,);
    fake.emitter.emit("console", consoleError("kaboom",),);
    expect(() => tracker.assert()).toThrow(/console\.error: kaboom/,);
    tracker.detach();
  });

  test("allowlisted console errors do not fail assert()", () => {
    const fake = fakePage();
    const tracker = trackPageErrors(fake.page, { allowlist: [/401 \(Unauthorized\)/,], },);
    fake.emitter.emit("console", consoleError("GET http://x/me 401 (Unauthorized)", "http://x/me",),);
    expect(() => tracker.assert()).not.toThrow();
    tracker.detach();
  });

  test("a 404 reported by both console and response is recorded once", () => {
    const fake = fakePage();
    const tracker = trackPageErrors(fake.page,);
    const url = "http://x/missing.png";
    fake.emitter.emit("console", consoleError(`Failed to load resource: 404 ${url}`, url,),);
    fake.emitter.emit("response", { status: () => 404, statusText: () => "Not Found", url: () => url, },);
    expect(tracker.errors,).toHaveLength(1,);
    expect(tracker.errors[0],).toContain("404",);
    tracker.detach();
  });

  test("detach() stops recording", () => {
    const fake = fakePage();
    const tracker = trackPageErrors(fake.page,);
    tracker.detach();
    fake.emitter.emit("pageerror", new Error("late",),);
    expect(tracker.errors,).toHaveLength(0,);
    expect(() => tracker.assert()).not.toThrow();
  });
});
