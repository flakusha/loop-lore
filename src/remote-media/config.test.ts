// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for remote-media config. Every case passes an explicit env
 * object — no `process.env` mutation, safe under parallel test runs.
 */
import { describe, expect, it, } from "bun:test";
import {
  loadRemoteMediaConfig,
  parseRemoteMediaConfig,
  redactedRemoteMediaConfig,
  remoteMediaEnvKeys,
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
    expect(config.turnMode,).toBe("static",);
    expect(config.turnSecret,).toBeUndefined();
    expect(config.turnTtlSec,).toBe(3600,);
    expect(config.consentAllParty,).toBe(true,);
    expect(config.mediamtxWhipBase,).toBeUndefined();
    expect(config.mediamtxWhepBase,).toBeUndefined();
    expect(config.federationAllowRemotePublishers,).toBe(false,);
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

  it("accepts recording=consented and rejects on/other modes", () => {
    const consented = parseRemoteMediaConfig({
      ...enabledLivekit,
      REMOTE_MEDIA_RECORDING: "consented",
    },);

    expect(consented.enabled,).toBe(true,);
    expect(consented.recording,).toBe("consented",);
    expect(consented.issues,).toEqual([],);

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

describe("remote-media Phase-1 config", () => {
  it("exposes the new env keys", () => {
    expect(remoteMediaEnvKeys.turnMode,).toBe("REMOTE_MEDIA_TURN_MODE",);
    expect(remoteMediaEnvKeys.turnSecret,).toBe("REMOTE_MEDIA_TURN_SECRET",);
    expect(remoteMediaEnvKeys.turnTtlSec,).toBe("REMOTE_MEDIA_TURN_TTL_SEC",);
    expect(remoteMediaEnvKeys.consentAllParty,).toBe("REMOTE_MEDIA_CONSENT_REQUIRE_ALL_PARTY",);
    expect(remoteMediaEnvKeys.mediamtxWhipBase,).toBe("REMOTE_MEDIA_MEDIAMTX_WHIP_BASE",);
    expect(remoteMediaEnvKeys.mediamtxWhepBase,).toBe("REMOTE_MEDIA_MEDIAMTX_WHEP_BASE",);
    expect(remoteMediaEnvKeys.federationAllowRemotePublishers,).toBe(
      "REMOTE_MEDIA_FEDERATION_ALLOW_REMOTE_PUBLISHERS",
    );
  });

  it("parses ephemeral-coturn with secret and ttl", () => {
    const config = parseRemoteMediaConfig({
      ...enabledLivekit,
      REMOTE_MEDIA_TURN_MODE: "ephemeral-coturn",
      REMOTE_MEDIA_TURN_SECRET: "turn-secret",
      REMOTE_MEDIA_TURN_TTL_SEC: "600",
    },);

    expect(config.enabled,).toBe(true,);
    expect(config.turnMode,).toBe("ephemeral-coturn",);
    expect(config.turnSecret,).toBe("turn-secret",);
    expect(config.turnTtlSec,).toBe(600,);
    expect(config.issues,).toEqual([],);
  });

  it("fails closed (no static fallback) for ephemeral-coturn without a secret", () => {
    const config = parseRemoteMediaConfig({
      ...enabledLivekit,
      REMOTE_MEDIA_TURN_MODE: "ephemeral-coturn",
    },);

    expect(config.enabled,).toBe(false,);
    expect(config.turnMode,).toBe("ephemeral-coturn",);
    expect(config.issues.join(" ",),).toContain("REMOTE_MEDIA_TURN_SECRET",);
    expect(toIceServers(config,),).toEqual([],);
  });

  it("does not require a secret for ephemeral-coturn while disabled", () => {
    const config = parseRemoteMediaConfig({ REMOTE_MEDIA_TURN_MODE: "ephemeral-coturn", },);
    expect(config.enabled,).toBe(false,);
    expect(config.issues,).toEqual([],);
  });

  it("rejects an unknown turn mode", () => {
    const config = parseRemoteMediaConfig({
      ...enabledLivekit,
      REMOTE_MEDIA_TURN_MODE: "oauth",
    },);

    expect(config.enabled,).toBe(false,);
    expect(config.turnMode,).toBe("static",);
    expect(config.issues.join(" ",),).toContain("REMOTE_MEDIA_TURN_MODE",);
  });

  it("enforces turn TTL bounds 60..172800", () => {
    for (const ttl of ["60", "172800",]) {
      const ok = parseRemoteMediaConfig({ ...enabledLivekit, REMOTE_MEDIA_TURN_TTL_SEC: ttl, },);
      expect(ok.enabled,).toBe(true,);
      expect(ok.turnTtlSec,).toBe(Number(ttl,),);
    }

    for (const ttl of ["59", "172801", "0", "-5", "1.5", "abc",]) {
      const bad = parseRemoteMediaConfig({ ...enabledLivekit, REMOTE_MEDIA_TURN_TTL_SEC: ttl, },);
      expect(bad.enabled,).toBe(false,);
      expect(bad.issues.join(" ",),).toContain("REMOTE_MEDIA_TURN_TTL_SEC",);
    }
  });

  it("parses consent and federation flags with safe defaults", () => {
    const off = parseRemoteMediaConfig({
      ...enabledLivekit,
      REMOTE_MEDIA_CONSENT_REQUIRE_ALL_PARTY: "0",
      REMOTE_MEDIA_FEDERATION_ALLOW_REMOTE_PUBLISHERS: "true",
    },);

    expect(off.consentAllParty,).toBe(false,);
    expect(off.federationAllowRemotePublishers,).toBe(true,);

    const named = parseRemoteMediaConfig({
      ...enabledLivekit,
      REMOTE_MEDIA_CONSENT_REQUIRE_ALL_PARTY: "false",
    },);

    expect(named.consentAllParty,).toBe(false,);

    for (
      const key of [
        "REMOTE_MEDIA_CONSENT_REQUIRE_ALL_PARTY",
        "REMOTE_MEDIA_FEDERATION_ALLOW_REMOTE_PUBLISHERS",
      ] as const
    ) {
      const bad = parseRemoteMediaConfig({ ...enabledLivekit, [key]: "maybe", },);
      expect(bad.enabled,).toBe(false,);
      expect(bad.issues.join(" ",),).toContain(key,);
    }
  });

  it("accepts http(s) mediamtx bases and rejects credentials/query/other schemes", () => {
    const ok = parseRemoteMediaConfig({
      ...enabledLivekit,
      REMOTE_MEDIA_MEDIAMTX_WHIP_BASE: "http://media.example.com:8889/whip",
      REMOTE_MEDIA_MEDIAMTX_WHEP_BASE: "https://media.example.com/whep",
    },);

    expect(ok.enabled,).toBe(true,);
    expect(ok.mediamtxWhipBase,).toBe("http://media.example.com:8889/whip",);
    expect(ok.mediamtxWhepBase,).toBe("https://media.example.com/whep",);

    const badValues = [
      "ftp://media.example.com/whip",
      "http://user:pass@media.example.com/whip",
      "http://media.example.com/whip?token=x",
      "not a url",
    ];

    for (const value of badValues) {
      const badWhip = parseRemoteMediaConfig({
        ...enabledLivekit,
        REMOTE_MEDIA_MEDIAMTX_WHIP_BASE: value,
      },);

      expect(badWhip.enabled,).toBe(false,);
      expect(badWhip.mediamtxWhipBase,).toBeUndefined();
      expect(badWhip.issues.join(" ",),).toContain("REMOTE_MEDIA_MEDIAMTX_WHIP_BASE",);

      const badWhep = parseRemoteMediaConfig({
        ...enabledLivekit,
        REMOTE_MEDIA_MEDIAMTX_WHEP_BASE: value,
      },);

      expect(badWhep.enabled,).toBe(false,);
      expect(badWhep.mediamtxWhepBase,).toBeUndefined();
      expect(badWhep.issues.join(" ",),).toContain("REMOTE_MEDIA_MEDIAMTX_WHEP_BASE",);
    }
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

  it("prefers passed ephemeral creds over static env creds", () => {
    const config = parseRemoteMediaConfig({
      ...enabledLivekit,
      REMOTE_MEDIA_TURN_URLS: "turn:turn.example.com:3478",
      REMOTE_MEDIA_TURN_USERNAME: "static-user",
      REMOTE_MEDIA_TURN_CREDENTIAL: "static-cred",
    },);

    expect(
      toIceServers(config, { username: "1700003600:user-42", credential: "eph-cred", },),
    ).toEqual([
      { urls: ["stun:turn.example.com:3478",], },
      {
        urls: ["turn:turn.example.com:3478",],
        username: "1700003600:user-42",
        credential: "eph-cred",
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

  it("redacts turnSecret and keeps new non-secret fields", () => {
    const config = parseRemoteMediaConfig({
      ...enabledLivekit,
      REMOTE_MEDIA_TURN_MODE: "ephemeral-coturn",
      REMOTE_MEDIA_TURN_SECRET: "turn-secret-value",
      REMOTE_MEDIA_TURN_TTL_SEC: "600",
      REMOTE_MEDIA_RECORDING: "consented",
      REMOTE_MEDIA_MEDIAMTX_WHIP_BASE: "http://media.example.com:8889/whip",
    },);

    expect(config.issues.join(" ",),).not.toContain("turn-secret-value",);
    const redacted = redactedRemoteMediaConfig(config,);
    expect(JSON.stringify(redacted,),).not.toContain("turn-secret-value",);
    expect(redacted.turnSecret,).toBe("[redacted]",);
    expect(redacted.turnMode,).toBe("ephemeral-coturn",);
    expect(redacted.turnTtlSec,).toBe(600,);
    expect(redacted.recording,).toBe("consented",);
    expect(redacted.consentAllParty,).toBe(true,);
    expect(redacted.mediamtxWhipBase,).toBe("http://media.example.com:8889/whip",);
    expect(redacted.federationAllowRemotePublishers,).toBe(false,);
  });
});
