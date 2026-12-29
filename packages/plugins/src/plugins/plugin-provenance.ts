// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { createPublicKey, verify as cryptoVerify, } from "node:crypto";
import type { LoadedPlugin, PluginOrigin, PluginProvenance, PluginTrustTier, } from "./types";

export interface PluginTrustConfig {
  mode: "permissive" | "strict";
  publishers: Record<string, string>;
}

let trustConfig: PluginTrustConfig = { mode: "permissive", publishers: {}, };

export function setPluginTrustConfig(config: Partial<PluginTrustConfig>,): void {
  trustConfig = {
    mode: config.mode ?? trustConfig.mode,
    publishers: config.publishers ?? trustConfig.publishers,
  };
}

export function getPluginTrustConfig(): PluginTrustConfig {
  return trustConfig;
}

export interface ProvenanceVerificationResult {
  ok: boolean;
  tier: PluginTrustTier;
  reason?: string;
}

export function verifyPluginProvenance(
  provenance: PluginProvenance,
  config: PluginTrustConfig = getPluginTrustConfig(),
): ProvenanceVerificationResult {
  const publisher = provenance.publisher;
  const hash = provenance.artifactHash;
  const sig = provenance.signature;
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash,)) {
    return { ok: false, tier: "local-unsigned", reason: "missing_or_invalid_hash", };
  }
  if (!sig) {
    return { ok: false, tier: "local-unsigned", reason: "missing_signature", };
  }
  if (!publisher || !config.publishers[publisher]) {
    return { ok: false, tier: "local-unsigned", reason: "unknown_publisher", };
  }
  let publicKey;
  try {
    publicKey = createPublicKey(config.publishers[publisher],);
  } catch {
    return { ok: false, tier: "local-unsigned", reason: "keyring_misconfig", };
  }
  let ok = false;
  try {
    ok = cryptoVerify(null, Buffer.from(hash, "hex",), publicKey, Buffer.from(sig, "base64",),);
  } catch {
    ok = false;
  }
  if (!ok) {
    return { ok: false, tier: "local-unsigned", reason: "invalid_signature", };
  }
  return { ok: true, tier: "catalog-signed", };
}

export function resolveTrustTier(origin: PluginOrigin, provenance?: PluginProvenance,): PluginTrustTier {
  if (origin === "core") { return "core"; }
  if (origin === "local") { return "local-unsigned"; }
  const cfg = getPluginTrustConfig();
  const v = verifyPluginProvenance(provenance ?? {}, cfg,);
  return v.ok ? "catalog-signed" : "local-unsigned";
}

export function canEnablePlugin(plugin: LoadedPlugin,): { allowed: boolean; tier: PluginTrustTier; reason?: string; } {
  const origin = plugin.origin;
  if (origin === "core") { return { allowed: true, tier: "core", }; }
  if (origin === "local") { return { allowed: true, tier: "local-unsigned", }; }
  const cfg = getPluginTrustConfig();
  if (cfg.mode !== "strict") {
    const v = verifyPluginProvenance(plugin.provenance ?? {}, cfg,);
    return { allowed: true, tier: v.ok ? "catalog-signed" : "local-unsigned", };
  }
  const v = verifyPluginProvenance(plugin.provenance ?? {}, cfg,);
  if (!v.ok) {
    return { allowed: false, tier: "local-unsigned", reason: v.reason, };
  }
  return { allowed: true, tier: "catalog-signed", };
}
