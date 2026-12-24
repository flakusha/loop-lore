// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for Phase-0 remote-media config. Every case passes an explicit env
 * object — no `process.env` mutation, safe under parallel test runs.
 */
import { describe, expect, it, } from "bun:test";
import {
  loadRemoteMediaConfig,
  parseRemoteMediaConfig,
  redactedRemoteMediaConfig,
  toIceServers,
} from "./config";

const enabledLivekit = {
  REMOTE_MEDIA_ENABLED: "1",
  REMOTE_MEDIA_PROVIDER: "livekit",
} as const;

describe("remote-media config defaults", () => {
  it("is disabled with safe defaults when env is empty", () => {
    const config = parseRemoteMediaConfig({},);
    expect(config.enabled,).toBe(false,);
    expect(config.provider,).toBe("none",);
    expect(config.turnUrls,).toEqual([],);
    expect(config.maxParticipants,).toBe(8,);
    expect(config.recording,).toBe("off",);
    expect(config.issues,).toEqual([],);
    expect(toIceServers(config,),).toEqual([],);
  });
});

describe("remote-media config parsing", () => {
  it("parses enabled mesh with comma-separated TURN urls and bounds", () => {
    const config = parseRemoteMediaConfig({
      REMOTE_MEDIA_ENABLED: "true",
      REMOTE_MEDIA_PROVIDER: "mesh",
      REMOTE_MEDIA_TURN_URLS: " turn:turn.example.com:3478 , turns:turn.example.com:443 ",
      REMOTE_MEDIA_TURN_USERNAME: "user",
      REMOTE_MEDIA_TURN_CREDENTIAL: "secret-cred",
      REMOTE_MEDIA_MAX_PARTICIPANTS: "4",
      REMOTE_MEDIA_RECORDING: "off",
    },);

    expect(config.enabled,).toBe(true,);
    expect(config.provider,).toBe("mesh",);
    expect(config.turnUrls,).toEqual([
      "turn:turn.example.com:3478",
      "turns:turn.example.com:443",
    ],);

    expect(config.maxParticipants,).toBe(4,);
    expect(config.issues,).toEqual([],);
  });

  it("loadRemoteMediaConfig delegates to the explicit env map", () => {
    expect(loadRemoteMediaConfig(enabledLivekit,).enabled,).toBe(true,);
    expect(loadRemoteMediaConfig({},).provider,).toBe("none",);
  });
});

describe("remote-media config fail-closed validation", () => {
  it("rejects an unknown provider", () => {
    const config = parseRemoteMediaConfig({ ...enabledLivekit, REMOTE_MEDIA_PROVIDER: "zoom", },);
    expect(config.enabled,).toBe(false,);
    expect(config.provider,).toBe("none",);
    expect(config.issues.join(" ",),).toContain("REMOTE_MEDIA_PROVIDER",);
  });

  it("rejects any recording mode other than off in Phase 0", () => {
    const config = parseRemoteMediaConfig({ ...enabledLivekit, REMOTE_MEDIA_RECORDING: "on", },);
    expect(config.enabled,).toBe(false,);
    expect(config.recording,).toBe("off",);
    expect(config.issues.join(" ",),).toContain("REMOTE_MEDIA_RECORDING",);
  });

  it("rejects enabled without a provider, bad enabled flags, and bad bounds", () => {
    const noProvider = parseRemoteMediaConfig({ REMOTE_MEDIA_ENABLED: "1", },);
    expect(noProvider.enabled,).toBe(false,);
    const badFlag = parseRemoteMediaConfig({ ...enabledLivekit, REMOTE_MEDIA_ENABLED: "yes", },);
    expect(badFlag.enabled,).toBe(false,);
    const badMax = parseRemoteMediaConfig({
      ...enabledLivekit,
      REMOTE_MEDIA_MAX_PARTICIPANTS: "9999",
    },);

    expect(badMax.enabled,).toBe(false,);
    const badUrl = parseRemoteMediaConfig({
      ...enabledLivekit,
      REMOTE_MEDIA_TURN_URLS: "http://turn.example.com",
    },);

    expect(badUrl.enabled,).toBe(false,);
    const partialCreds = parseRemoteMediaConfig({
      ...enabledLivekit,
      REMOTE_MEDIA_TURN_USERNAME: "user",
    },);

    expect(partialCreds.enabled,).toBe(false,);
  });
});

describe("toIceServers", () => {
  it("defaults to Cloudflare STUN when enabled with no TURN urls", () => {
    expect(toIceServers(parseRemoteMediaConfig(enabledLivekit,),),).toEqual([
      { urls: ["stun:stun.cloudflare.com:3478",], },
    ],);
  });

  it("derives STUN from the TURN host and attaches credentials when configured", () => {
    const config = parseRemoteMediaConfig({
      ...enabledLivekit,
      REMOTE_MEDIA_TURN_URLS: "turn:turn.example.com:3478",
      REMOTE_MEDIA_TURN_USERNAME: "user",
      REMOTE_MEDIA_TURN_CREDENTIAL: "secret-cred",
    },);

    expect(toIceServers(config,),).toEqual([
      { urls: ["stun:turn.example.com:3478",], },
      {
        urls: ["turn:turn.example.com:3478",],
        username: "user",
        credential: "secret-cred",
      },
    ],);
  });

  it("uses explicit stun: urls and omits credentials when not configured", () => {
    const config = parseRemoteMediaConfig({
      ...enabledLivekit,
      REMOTE_MEDIA_TURN_URLS: "stun:stun.example.com:3478,turn:turn.example.com:3478",
    },);

    expect(toIceServers(config,),).toEqual([
      { urls: ["stun:stun.example.com:3478",], },
      { urls: ["turn:turn.example.com:3478",], },
    ],);
  });
});

describe("secret hygiene", () => {
  it("never puts the credential in issues or the redacted copy", () => {
    const config = parseRemoteMediaConfig({
      ...enabledLivekit,
      REMOTE_MEDIA_RECORDING: "on",
      REMOTE_MEDIA_TURN_CREDENTIAL: "secret-cred",
      REMOTE_MEDIA_TURN_USERNAME: "user",
    },);

    expect(config.issues.join(" ",),).not.toContain("secret-cred",);
    const redacted = redactedRemoteMediaConfig(config,);
    expect(JSON.stringify(redacted,),).not.toContain("secret-cred",);
    expect(JSON.stringify(redacted,),).not.toContain("user",);
    expect(redacted.turnCredential,).toBe("[redacted]",);
  });
});
