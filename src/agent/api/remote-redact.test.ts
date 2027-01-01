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

  test("strips userinfo from git+ssh, ssh+git and ftp bare URLs", () => {
    expect(redactRemoteUrl("git+ssh://git@github.com/o/r.git",),).toBe("git+ssh://github.com/o/r.git",);
    expect(redactRemoteUrl("ssh+git://user:hunter2@github.com/o/r.git",),).toBe("ssh+git://github.com/o/r.git",);
    expect(redactRemoteUrl("ftp://user:hunter2@ftp.example.com/r.git",),).toBe("ftp://ftp.example.com/r.git",);
  });

  test("strips userinfo from git+ssh, ssh+git and ftp URLs embedded in text", () => {
    expect(redactRemoteUrl("fatal: git+ssh://user:hunter2@github.com/o/r.git failed",),).toBe(
      "fatal: git+ssh://github.com/o/r.git failed",
    );

    expect(redactRemoteUrl("fatal: ssh+git://user:hunter2@github.com/o/r.git failed",),).toBe(
      "fatal: ssh+git://github.com/o/r.git failed",
    );

    const out = redactRemoteUrl("fatal: unable to access 'ftp://user:hunter2@ftp.example.com/r.git': failed",);
    expect(out,).toBe("fatal: unable to access 'ftp://ftp.example.com/r.git': failed",);
    expect(out,).not.toContain("hunter2",);
  });

  test("strips percent-encoded userinfo (user%3Aname:pass@host)", () => {
    expect(redactRemoteUrl("https://user%3Aname:hunter2@github.com/o/r.git",),).toBe(
      "https://github.com/o/r.git",
    );

    expect(redactRemoteUrl("fatal: https://user%3Aname:hunter2@github.com/o/r.git failed",),).toBe(
      "fatal: https://github.com/o/r.git failed",
    );
  });

  test("strips credential params after other params and repeated params", () => {
    expect(redactRemoteUrl("https://github.com/o/r.git?keep=1&token=abc&x=2",),).toBe(
      "https://github.com/o/r.git?keep=1&x=2",
    );

    expect(redactRemoteUrl("https://github.com/o/r.git?token=a&token=b&keep=1",),).toBe(
      "https://github.com/o/r.git?keep=1",
    );
  });

  test("does not strip innocent params that merely contain a weak credential word", () => {
    expect(redactRemoteUrl("https://github.com/o/r.git?author=me",),).toBe(
      "https://github.com/o/r.git?author=me",
    );

    expect(redactRemoteUrl("https://github.com/o/r.git?author=me&auth=xyz&monkey=1&keep=1",),).toBe(
      "https://github.com/o/r.git?author=me&monkey=1&keep=1",
    );

    expect(redactRemoteUrl("fatal: https://github.com/o/r.git?author=me&token=abc failed",),).toBe(
      "fatal: https://github.com/o/r.git?author=me failed",
    );
  });

  test("still strips exact-segment auth and camelCase authToken params", () => {
    expect(redactRemoteUrl("https://github.com/o/r.git?auth=xyz&keep=1",),).toBe(
      "https://github.com/o/r.git?keep=1",
    );

    expect(redactRemoteUrl("https://github.com/o/r.git?authToken=abc&x=1",),).toBe(
      "https://github.com/o/r.git?x=1",
    );
  });

  test("malformed non-https scheme URLs lose userinfo textually, not wholesale", () => {
    expect(redactRemoteUrl("ftp://user:hunter2@[::1/r.git",),).toBe("ftp://[::1/r.git",);
    expect(redactRemoteUrl("git+ssh://user:hunter2@[::1/r.git",),).toBe("git+ssh://[::1/r.git",);
  });
});
