// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { redactRemoteUrl, } from "./remote-redact";

describe("redactRemoteUrl", () => {
  test("strips user:pass userinfo from https URLs", () => {
    expect(redactRemoteUrl("https://user:hunter2@github.com/o/r.git",),).toBe("https://github.com/o/r.git",);
  });

  test("strips token-only userinfo (username can be a credential)", () => {
    expect(redactRemoteUrl("https://ghp_secretToken123@github.com/o/r.git",),).toBe("https://github.com/o/r.git",);
  });

  test("strips credential-ish query params case-insensitively, keeps others", () => {
    expect(redactRemoteUrl("https://github.com/o/r.git?token=abc&keep=1&API_KEY=x&Password=y&ref=main",),).toBe(
      "https://github.com/o/r.git?keep=1&ref=main",
    );
  });

  test("strips fragments", () => {
    expect(redactRemoteUrl("https://github.com/o/r.git#frag",),).toBe("https://github.com/o/r.git",);
  });

  test("scp-style git@host:path becomes host:path", () => {
    expect(redactRemoteUrl("git@github.com:o/r.git",),).toBe("github.com:o/r.git",);
  });

  test("ssh URL userinfo stripped, port preserved", () => {
    expect(redactRemoteUrl("ssh://git@github.com:2222/o/r.git",),).toBe("ssh://github.com:2222/o/r.git",);
  });

  test("IPv6 host preserved, userinfo stripped", () => {
    expect(redactRemoteUrl("https://user:pass@[::1]:8080/r.git",),).toBe("https://[::1]:8080/r.git",);
  });

  test("plain URL untouched", () => {
    expect(redactRemoteUrl("https://github.com/o/r.git",),).toBe("https://github.com/o/r.git",);
  });

  test("garbage strings pass through unchanged", () => {
    expect(redactRemoteUrl("not a url at all",),).toBe("not a url at all",);
    expect(redactRemoteUrl("hello",),).toBe("hello",);
  });

  test("URLs embedded in git stderr text are redacted in place", () => {
    const out = redactRemoteUrl("fatal: unable to access 'https://user:hunter2@github.com/o/r.git?token=abc': failed",);
    expect(out,).toBe("fatal: unable to access 'https://github.com/o/r.git': failed",);
    expect(out,).not.toContain("hunter2",);
    expect(out,).not.toContain("token=abc",);
  });

  test("never throws on malformed URL-ish input", () => {
    expect(() => redactRemoteUrl("https://[::1",)).not.toThrow();
    expect(redactRemoteUrl("https://[::1",),).toBe("https://[::1",);
  });
});
