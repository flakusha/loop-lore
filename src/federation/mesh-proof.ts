// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/federation/mesh-proof.ts — HMAC proof-of-possession for the mesh
// reserve endpoint. The mesh PSK used to be read only as an on/off flag on
// `/api/mesh-reserve`, so anyone reachable could name a trusted origin and
// receive that peer's inbound content key. Senders now sign the canonical
// reservation material with the shared PSK (HMAC-SHA256) and receivers
// verify it (timing-safe) before trusting the request at all.
import { createHmac, timingSafeEqual, } from "node:crypto";
import { safeJsonStringify, } from "../utils";

/** Reservation fields both sides sign (the reserve request body). */
export interface MeshReserveMaterial {
  senderOrigin: string;
  contentHash: string;
  sizeBytes: number;
  contentType?: string;
  ttlMs?: number;
}

/**
 * Canonical string of the reservation material: fixed key order with
 * optional fields normalized to null, so sender and receiver serialize
 * identically regardless of what the HTTP layer preserved.
 * @param material Reservation fields.
 * @returns Deterministic JSON string to sign.
 */
function canonical(material: MeshReserveMaterial,): string {
  const result = safeJsonStringify({
    senderOrigin: material.senderOrigin,
    contentHash: material.contentHash,
    sizeBytes: material.sizeBytes,
    contentType: material.contentType ?? null,
    ttlMs: material.ttlMs ?? null,
  },);

  // Plain string/number/null data cannot fail serialization.
  return result.ok ? result.value : "";
}

/**
 * Hex HMAC-SHA256 over a canonical string. Shared by the reserve proof and
 * the advisory mesh intel feed; neither signs arbitrary caller bytes.
 * @param secret Shared mesh PSK
 * @param material Canonical string to sign
 * @returns hex digest
 */
export async function meshHmacHex(secret: string, material: string,): Promise<string> {
  return createHmac("sha256", secret,).update(material,).digest("hex",);
}

/** Canonical material for the PSK-derived bearer credential. */
export const MESH_BEARER_MATERIAL = "loop-lore-mesh-bearer-v1";

/**
 * PSK-derived bearer credential for peer mesh POSTs. A cross-site page
 * cannot attach a bearer header without a CORS preflight, so CSRF can
 * exempt a mesh request carrying this proof while still rejecting a
 * cookie-only caller.
 * @param secret Shared mesh PSK
 * @returns `Bearer <hex HMAC>` header value
 */
export async function meshBearerAuthorization(secret: string,): Promise<string> {
  return `Bearer ${await meshHmacHex(secret, MESH_BEARER_MATERIAL,)}`;
}

/**
 * Verify the mesh bearer credential in constant time.
 * @param secret Shared mesh PSK
 * @param authorization Raw Authorization header, or null
 * @returns true only for an exact PSK proof
 */
export function verifyMeshBearer(
  secret: string,
  authorization: string | null,
): boolean {
  if (authorization === null || !authorization.startsWith("Bearer ",)) { return false; }
  const expected = Buffer.from(createHmac("sha256", secret,).update(MESH_BEARER_MATERIAL,).digest("hex",), "hex",);
  const claimed = Buffer.from(authorization.slice(7,), "hex",);
  return expected.length === claimed.length && timingSafeEqual(expected, claimed,);
}

/** Canonical retract material: the content id and origin being retracted. */
export function retractMaterial(contentId: string, origin: string,): string {
  const result = safeJsonStringify({ contentId, origin, },);
  return result.ok ? result.value : "";
}

/**
 * Sign a retraction with the mesh PSK, binding the proof to both fields.
 * @param secret Shared mesh PSK
 * @param material Canonical retraction material
 * @returns hex HMAC proof
 */
export function meshRetractProof(secret: string, material: string,): Promise<string> {
  return meshHmacHex(secret, material,);
}

/**
 * Verify a retraction proof in constant time.
 * @param secret Shared mesh PSK
 * @param material Canonical retraction material
 * @param proof Claimed hex digest
 * @returns true only for an exact proof
 */
export function verifyMeshRetractProof(
  secret: string,
  material: string,
  proof: unknown,
): Promise<boolean> {
  return verifyMeshHmacHex(secret, material, proof,);
}

/**
 * Constant-time comparison of a hex HMAC proof.
 * @param secret Shared mesh PSK
 * @param material Canonical string that was signed
 * @param proof Claimed hex digest
 * @returns true when the proof matches
 */
export async function verifyMeshHmacHex(
  secret: string,
  material: string,
  proof: unknown,
): Promise<boolean> {
  if (typeof proof !== "string") { return false; }
  const expected = Buffer.from(await meshHmacHex(secret, material,), "hex",);
  const claimed = Buffer.from(proof, "hex",);
  return expected.length === claimed.length && timingSafeEqual(expected, claimed,);
}

/**
 * Compute the mesh reserve proof: hex HMAC-SHA256 of the canonical
 * reservation material keyed by the mesh PSK.
 * @param secret Shared mesh PSK (config.federation.meshPsk).
 * @param material Reservation fields exactly as they will be sent.
 * @returns {Promise} Hex digest to attach as the body `proof` field.
 */
export async function meshReserveProof(
  secret: string,
  material: MeshReserveMaterial,
): Promise<string> {
  return meshHmacHex(secret, canonical(material,),);
}

/**
 * Verify a mesh reserve proof in constant time.
 * @param secret Shared mesh PSK (config.federation.meshPsk).
 * @param material Reservation fields as received.
 * @param proof Claimed hex digest from the request body.
 * @returns {Promise} True when the proof matches.
 */
export async function verifyMeshReserveProof(
  secret: string,
  material: MeshReserveMaterial,
  proof: unknown,
): Promise<boolean> {
  return verifyMeshHmacHex(secret, canonical(material,), proof,);
}
