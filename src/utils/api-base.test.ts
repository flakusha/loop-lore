// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Call-time API-base precedence: env > configured > default. */
import { afterEach, describe, expect, it, } from "bun:test";
import { resolveApiBase, } from "./api-base";

const saved = process.env.LOOP_LORE_API_BASE_URL;

afterEach(() => {
  if (saved === undefined) { delete process.env.LOOP_LORE_API_BASE_URL; }
  else { process.env.LOOP_LORE_API_BASE_URL = saved; }
},);

describe("resolveApiBase", () => {
  it("prefers the env var over everything", () => {
    process.env.LOOP_LORE_API_BASE_URL = "http://env:4000";
    expect(resolveApiBase("http://default:3000", "http://configured:3000",),).toBe("http://env:4000",);
  });

  it("uses the configured base when env is unset, ignoring blanks", () => {
    delete process.env.LOOP_LORE_API_BASE_URL;
    expect(resolveApiBase("http://default:3000", "http://configured:3000",),).toBe("http://configured:3000",);
    expect(resolveApiBase("http://default:3000", "   ",),).toBe("http://default:3000",);
  });

  it("falls back to the default base", () => {
    delete process.env.LOOP_LORE_API_BASE_URL;
    expect(resolveApiBase("http://default:3000",),).toBe("http://default:3000",);
    expect(resolveApiBase(),).toBe("http://localhost:3000",);
  });
});
