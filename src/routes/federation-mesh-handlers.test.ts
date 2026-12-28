// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct tests for the mesh reserve/deliver handler bodies extracted for the
 * size budget: happy paths plus the capacity and trust rejection branches.
 */
import { describe, expect, test, } from "bun:test";
import type { Config, FederationConfig, } from "../config/schema";
import type { Db, } from "../db";
import { pskCipher, } from "../federation/cipher";
import { createMeshClock, } from "../federation/clock";
import { upsertPeer, } from "../federation/coordinator";
import { sealContent, } from "../federation/envelope";
import { meshReserveProof, } from "../federation/mesh-proof";
import { createTestDb, } from "../test-utils/create-test-db";
import { type MeshRouteOpts, } from "./federation-mesh-auth";
import { handleMeshDeliver, handleMeshReserve, } from "./federation-mesh-handlers";

const PSK = "handler-test-psk";
const cipher = pskCipher(PSK,);

function configWith(federation: Partial<FederationConfig>,): Config {
  const fed: FederationConfig = {
    enabled: federation.enabled ?? true,
    seeds: [],
    peers: [],
    meshPsk: federation.meshPsk ?? PSK,
    duplication: { mode: "trusted", peers: [], },
  };

  return {
    server: { host: "localhost", port: 3000, tls: undefined, },
    auth: { registrationOpen: false, },
    federation: fed,
  } as unknown as Config;
}

function optsFor(database: Db,): MeshRouteOpts {
  return { config: configWith({},), database, };
}

/** @param body */
async function signedReserveBody(body: {
  senderOrigin: string;
  contentHash: string;
  sizeBytes: number;
},) {
  return { ...body, proof: await meshReserveProof(PSK, body,), };
}

describe("handleMeshReserve", () => {
  test("grants a reservation to a trusted peer with a valid proof", async () => {
    const { db, } = await createTestDb();
    await upsertPeer(db, { origin: "https://a.example", state: "trusted", },);

    const body = await signedReserveBody({
      senderOrigin: "https://a.example",
      contentHash: "hash-happy",
      sizeBytes: 12,
    },);

    const res = await handleMeshReserve(optsFor(db,), body,);

    expect(res.status,).toBe(200,);
    const parsed = (await res.json()) as { reservationId: string; contentKey?: unknown };
    expect(typeof parsed.reservationId,).toBe("string",);
    expect(parsed.contentKey,).toBeUndefined();
  });

  test("answers 403 for an untrusted sender with a valid proof", async () => {
    const { db, } = await createTestDb();
    await upsertPeer(db, { origin: "https://untrusted.example", state: "pending", },);

    const body = await signedReserveBody({
      senderOrigin: "https://untrusted.example",
      contentHash: "hash-untrusted",
      sizeBytes: 12,
    },);

    const res = await handleMeshReserve(optsFor(db,), body,);

    expect(res.status,).toBe(403,);
    const parsed = (await res.json()) as { error: string };
    expect(parsed.error,).toContain("untrusted peer",);
  });

  test("answers 409 when the peer capacity would be exceeded", async () => {
    const { db, } = await createTestDb();
    await upsertPeer(db, {
      origin: "https://capped.example",
      state: "trusted",
      capacityBytes: 10,
    },);

    const body = await signedReserveBody({
      senderOrigin: "https://capped.example",
      contentHash: "hash-capped",
      sizeBytes: 20,
    },);

    const res = await handleMeshReserve(optsFor(db,), body,);

    expect(res.status,).toBe(409,);
    const parsed = (await res.json()) as { error: string };
    expect(parsed.error,).toContain("capacity exhausted",);
  });
});

describe("handleMeshDeliver", () => {
  test("stores a sealed envelope against a valid reservation", async () => {
    const { db, } = await createTestDb();
    await upsertPeer(db, { origin: "https://deliver.example", state: "trusted", },);
    const envelope = await sealContent({
      id: "handler-content-1",
      origin: "https://deliver.example",
      content: "happy payload",
      cipher,
    },);

    const reserve = await handleMeshReserve(
      optsFor(db,),
      await signedReserveBody({
        senderOrigin: "https://deliver.example",
        contentHash: envelope.hash,
        sizeBytes: envelope.size,
      },),
    );

    const { reservationId, } = (await reserve.json()) as { reservationId: string };

    const res = await handleMeshDeliver(
      optsFor(db,),
      { envelope, reservationId, },
      createMeshClock(),
    );

    expect(res.status,).toBe(200,);
    const parsed = (await res.json()) as { verdict: string };
    expect(parsed.verdict,).toBe("stored",);
  });

  test("rejects an envelope whose sender is not a trusted peer with 403", async () => {
    const { db, } = await createTestDb();
    const envelope = await sealContent({
      id: "handler-content-2",
      origin: "https://stranger.example",
      content: "untrusted payload",
      cipher,
    },);

    const res = await handleMeshDeliver(
      optsFor(db,),
      { envelope, reservationId: "any-reservation", },
      createMeshClock(),
    );

    expect(res.status,).toBe(403,);
    const parsed = (await res.json()) as { error: string };
    expect(parsed.error,).toBe("untrusted peer",);
  });

  test("rejects a delivery without a reservationId with 400", async () => {
    const { db, } = await createTestDb();
    const envelope = await sealContent({
      id: "handler-content-3",
      origin: "https://deliver.example",
      content: "no reservation",
      cipher,
    },);

    const res = await handleMeshDeliver(optsFor(db,), { envelope, }, createMeshClock(),);

    expect(res.status,).toBe(400,);
    const parsed = (await res.json()) as { error: string };
    expect(parsed.error,).toBe("reservationId is required",);
  });
});
