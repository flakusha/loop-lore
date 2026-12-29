// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { generateKeyPairSync, createHash, sign, type KeyObject, } from "node:crypto";
import { rmSync, } from "node:fs";
import { registry, } from "./registry";
import {
  canEnablePlugin,
  getPluginTrustConfig,
  resolveTrustTier,
  setPluginTrustConfig,
  verifyPluginProvenance,
} from "./plugin-provenance";
import type { LoadedPlugin, PluginProvenance, } from "./types";

const dirs: string[] = [];
const plugins: string[] = [];

afterEach(() => {
  setPluginTrustConfig({ mode: "permissive", publishers: {}, },);
  for (const name of plugins.splice(0,)) { registry.unregister(name,); }
  for (const dir of dirs.splice(0,)) { rmSync(dir, { recursive: true, force: true, },); }
},);

function makeKeypair() {
  const { publicKey, privateKey, } = generateKeyPairSync("ed25519",);
  return { publicKey: publicKey.export({ type: "spki", format: "pem", },).toString(), privateKey, };
}

function signProvenance(artifact: string, publisher: string, privateKey: KeyObject,) {
  const hash = createHash("sha256",).update(artifact,).digest("hex",);
  const sig = sign(null, Buffer.from(hash, "hex",), privateKey,).toString("base64",);
  return { publisher, artifactHash: hash, signature: sig, sourceKind: "catalog" as const, };
}

describe("plugin-provenance (P2.5)", () => {
  test("valid signed catalog artifact allowed in strict mode", () => {
    const kp = makeKeypair();
    const artifact = "artifact-bytes";
    const prov = signProvenance(artifact, "pub1", kp.privateKey,);
    setPluginTrustConfig({ mode: "strict", publishers: { pub1: kp.publicKey, }, },);
    const v = verifyPluginProvenance(prov as unknown as PluginProvenance,);
    expect(v.ok,).toBe(true,);
    expect(v.tier,).toBe("catalog-signed",);
  },);

  test("tampered hash rejected", () => {
    const kp = makeKeypair();
    const prov = signProvenance("artifact", "pub1", kp.privateKey,);
    prov.artifactHash = "0".repeat(64,);
    setPluginTrustConfig({ mode: "strict", publishers: { pub1: kp.publicKey, }, },);
    const v = verifyPluginProvenance(prov as unknown as PluginProvenance,);
    expect(v.ok,).toBe(false,);
  },);

  test("missing signature rejected", () => {
    const kp = makeKeypair();
    const prov = signProvenance("artifact", "pub1", kp.privateKey,);
    delete (prov as Record<string, unknown>).signature;
    setPluginTrustConfig({ mode: "strict", publishers: { pub1: kp.publicKey, }, },);
    const v = verifyPluginProvenance(prov as unknown as PluginProvenance,);
    expect(v.ok,).toBe(false,);
    expect(v.reason,).toBe("missing_signature",);
  },);

  test("unknown publisher rejected", () => {
    const kp = makeKeypair();
    const prov = signProvenance("artifact", "unknown", kp.privateKey,);
    setPluginTrustConfig({ mode: "strict", publishers: {}, },);
    const v = verifyPluginProvenance(prov as unknown as PluginProvenance,);
    expect(v.ok,).toBe(false,);
    expect(v.reason,).toBe("unknown_publisher",);
  },);

  test("keyring misconfig rejected", () => {
    const kp = makeKeypair();
    const prov = signProvenance("artifact", "pub1", kp.privateKey,);
    setPluginTrustConfig({ mode: "strict", publishers: { pub1: "not-a-key", }, },);
    const v = verifyPluginProvenance(prov as unknown as PluginProvenance,);
    expect(v.ok,).toBe(false,);
    expect(v.reason,).toBe("keyring_misconfig",);
  },);

  test("local-unsigned unaffected in strict mode", () => {
    const plugin = { manifest: { name: "l", version: "1", description: "d", author: "a", }, origin: "local", directory: "/tmp", } as LoadedPlugin;
    setPluginTrustConfig({ mode: "strict", publishers: {}, },);
    const g = canEnablePlugin(plugin,);
    expect(g.allowed,).toBe(true,);
    expect(g.tier,).toBe("local-unsigned",);
  },);

  test("core unaffected in strict mode", () => {
    const plugin = { manifest: { name: "c", version: "1", description: "d", author: "a", }, origin: "core", directory: "/tmp", } as LoadedPlugin;
    setPluginTrustConfig({ mode: "strict", publishers: {}, },);
    const g = canEnablePlugin(plugin,);
    expect(g.allowed,).toBe(true,);
    expect(g.tier,).toBe("core",);
  },);

  test("strict mode denies at registration boundary", () => {
    const plugin = { manifest: { name: "comm", version: "1", description: "d", author: "a", }, origin: "community", directory: "/tmp", provenance: { publisher: "nope", artifactHash: "0".repeat(64,), signature: "AAAA", }, } as LoadedPlugin;
    setPluginTrustConfig({ mode: "strict", publishers: {}, },);
    expect(() => registry.register(plugin,),).toThrow(/plugin trust denied/);
  },);

  test("signatureStatus populated on registered signed community plugin", () => {
    const kp = makeKeypair();
    const artifact = "artifact-bytes";
    const prov = signProvenance(artifact, "pub1", kp.privateKey,);
    setPluginTrustConfig({ mode: "strict", publishers: { pub1: kp.publicKey, }, },);
    const plugin = { manifest: { name: "signed-comm", version: "1", description: "d", author: "a", provenance: prov, }, origin: "community", directory: "/tmp", provenance: prov, } as LoadedPlugin;
    registry.register(plugin,);
    expect(plugin.trustTier,).toBe("catalog-signed",);
    expect(plugin.provenance?.signatureStatus,).toBe("valid",);
    // manifest provenance not mutated
    expect((plugin.manifest.provenance as unknown as Record<string, unknown>)?.signatureStatus,).toBeUndefined();
  },);

  test("denied unsigned plugin provenance not mutated", () => {
    const prov = { publisher: "nope", artifactHash: "0".repeat(64,), signature: "AAAA", };
    const plugin = { manifest: { name: "unsigned-comm", version: "1", description: "d", author: "a", provenance: prov, }, origin: "community", directory: "/tmp", provenance: prov, } as LoadedPlugin;
    setPluginTrustConfig({ mode: "strict", publishers: {}, },);
    const before = JSON.stringify(plugin.provenance,);
    try { registry.register(plugin,); } catch { /* expected */ }
    expect(JSON.stringify(plugin.provenance,),).toBe(before,);
  },);

  test("permissive mode unchanged", () => {
    const plugin = { manifest: { name: "comm2", version: "1", description: "d", author: "a", }, origin: "community", directory: "/tmp", } as LoadedPlugin;
    setPluginTrustConfig({ mode: "permissive", publishers: {}, },);
    registry.register(plugin,);
    expect(registry.getPlugin("comm2",),).toBeDefined();
  },);
},);

describe("getPluginTrustConfig", () => {
  test("returns the configured mode and publishers, keeping untouched fields on partial update", () => {
    const kp = makeKeypair();
    setPluginTrustConfig({ mode: "strict", publishers: { pub1: kp.publicKey, }, },);
    expect(getPluginTrustConfig(),).toEqual({
      mode: "strict",
      publishers: { pub1: kp.publicKey, },
    },);

    setPluginTrustConfig({ mode: "permissive", },);
    expect(getPluginTrustConfig(),).toEqual({
      mode: "permissive",
      publishers: { pub1: kp.publicKey, },
    },);
  },);
},);

describe("resolveTrustTier", () => {
  test("core and local origins resolve without provenance", () => {
    setPluginTrustConfig({ mode: "strict", publishers: {}, },);
    expect(resolveTrustTier("core", undefined,),).toBe("core",);
    expect(resolveTrustTier("local", undefined,),).toBe("local-unsigned",);
  },);

  test("community resolves to catalog-signed only when the signature verifies", () => {
    const kp = makeKeypair();
    const prov = signProvenance("artifact-bytes", "pub1", kp.privateKey,);
    setPluginTrustConfig({ mode: "strict", publishers: { pub1: kp.publicKey, }, },);

    expect(resolveTrustTier("community", prov as unknown as PluginProvenance,),).toBe("catalog-signed",);
    const tampered = { ...prov, artifactHash: "0".repeat(64,), };
    expect(resolveTrustTier("community", tampered as unknown as PluginProvenance,),).toBe("local-unsigned",);
    expect(resolveTrustTier("community", undefined,),).toBe("local-unsigned",);
  },);
},);
