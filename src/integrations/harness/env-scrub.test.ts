// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * env-scrub tests: loop-lore's own secrets are dropped before a harness child
 * spawns, third-party keys survive, and on-disk secret basenames are refused.
 *
 * Resource contract (parallel-safe): pure — no subprocess, no ports, no
 * filesystem, no module state.
 */
import { describe, expect, it, } from "bun:test";
import { isSecretBasename, minimalChildEnv, scrubEnv, } from "./env-scrub";

describe("scrubEnv", () => {
  it("removes loop-lore secrets but keeps a third-party API key", () => {
    const input: NodeJS.ProcessEnv = {
      NSFW_PII_SECRET: "nsfw",
      TELEMETRY_PII_SECRET: "telemetry",
      SERVER_ENCRYPTION_KEY: "smk",
      ASSETS_SIGNED_URL_SECRET: "signed",
      ANTHROPIC_API_KEY: "third-party",
      PATH: "/usr/bin",
    };

    const safe = scrubEnv(input,);

    expect(safe.NSFW_PII_SECRET,).toBeUndefined();
    expect(safe.TELEMETRY_PII_SECRET,).toBeUndefined();
    expect(safe.SERVER_ENCRYPTION_KEY,).toBeUndefined();
    expect(safe.ASSETS_SIGNED_URL_SECRET,).toBeUndefined();
    expect(safe.ANTHROPIC_API_KEY,).toBe("third-party",);
    expect(safe.PATH,).toBe("/usr/bin",);
    expect(input.NSFW_PII_SECRET,).toBe("nsfw",);
  });

  it("keeps keys it does not know", () => {
    expect(scrubEnv({ CUSTOM_FLAG: "1", },),).toEqual({ CUSTOM_FLAG: "1", },);
  });
});

describe("minimalChildEnv", () => {
  it("keeps the thread's own entries and never the server's provider keys", () => {
    // The spawn composes it exactly this way: the allowlist over the server
    // env, then the thread's own mount entries on top.
    const env = scrubEnv({
      ...minimalChildEnv({
        PATH: "/usr/bin",
        HOME: "/home/thread",
        ANTHROPIC_API_KEY: "server-anthropic-key",
        LLM_PROVIDER_API_KEY: "server-provider-key",
        DATABASE_URL: "postgres://server",
      } as NodeJS.ProcessEnv,),
      HARNESS_SECRET_MOUNT: "/tmp/thread/secrets",
    },);

    expect(env.PATH,).toBe("/usr/bin",);
    expect(env.HOME,).toBe("/home/thread",);
    expect(env.HARNESS_SECRET_MOUNT,).toBe("/tmp/thread/secrets",);
    expect(env.ANTHROPIC_API_KEY,).toBeUndefined();
    expect(env.LLM_PROVIDER_API_KEY,).toBeUndefined();
    expect(env.DATABASE_URL,).toBeUndefined();
  });
});

describe("isSecretBasename", () => {
  it("matches secret basenames case-insensitively", () => {
    for (
      const name of [
        "env.yaml",
        "ENV.YAML",
        "config.yaml",
        "config.toml",
        "configs/env.toml",
        ".credentials.env",
        ".env.local",
        "config.local.json",
        "certs/tls.PEM",
        "private.key",
        "id.p12",
        "C:\\keys\\server.KEY",
      ]
    ) {
      expect(isSecretBasename(name,),).toBe(true,);
    }
  });

  it("allows ordinary file basenames", () => {
    for (const name of ["notes.md", "settings.yaml", "environment", "keyboard.txt", "README",]) {
      expect(isSecretBasename(name,),).toBe(false,);
    }
  });
});
