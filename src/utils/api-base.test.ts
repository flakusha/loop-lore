// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Call-time API-base precedence: env > configured > default. */
import { afterEach, describe, expect, it, } from "bun:test";
import { resetEffectiveServerBindForTests, } from "../config/state-dir";
import { getApiBase, resolveApiBase, } from "./api-base";

const saved = process.env.LOOP_LORE_API_BASE_URL;
const savedPort = process.env.PORT;

afterEach(() => {
  if (saved === undefined) { delete process.env.LOOP_LORE_API_BASE_URL; }
  else { process.env.LOOP_LORE_API_BASE_URL = saved; }

  if (savedPort === undefined) { delete process.env.PORT; }
  else { process.env.PORT = savedPort; }

  resetEffectiveServerBindForTests();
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

  it("normalizes env and configured bases like getApiBase", () => {
    process.env.LOOP_LORE_API_BASE_URL = "  http://env:4000/  ";
    expect(resolveApiBase("http://default:3000",),).toBe("http://env:4000",);

    delete process.env.LOOP_LORE_API_BASE_URL;
    expect(resolveApiBase("http://default:3000", " http://configured:3000/// ",),).toBe(
      "http://configured:3000",
    );
  });

  it("getApiBase trims and strips the explicit env", () => {
    process.env.LOOP_LORE_API_BASE_URL = " http://explicit:5000// ";
    expect(getApiBase(),).toBe("http://explicit:5000",);
  });

  it("does not validate URLs: non-URL values pass through untouched", () => {
    delete process.env.LOOP_LORE_API_BASE_URL;
    expect(resolveApiBase("not-a-url",),).toBe("not-a-url",);
    expect(resolveApiBase("http://default", "::not a url::",),).toBe("::not a url::",);
  });

  it("strips every trailing slash, not just the first", () => {
    delete process.env.LOOP_LORE_API_BASE_URL;
    expect(resolveApiBase("http://default:3000", "http://configured:3000///",),).toBe(
      "http://configured:3000",
    );
  });

  it("treats a whitespace-only env value as unset", () => {
    process.env.LOOP_LORE_API_BASE_URL = "   ";
    expect(resolveApiBase("http://default:3000", "http://configured:3000",),).toBe(
      "http://configured:3000",
    );
  });
});
