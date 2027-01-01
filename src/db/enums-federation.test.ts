// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Node-role advertisement: the closed pair the mesh and instance-state share. */
import { describe, expect, test, } from "bun:test";
import {
  PEER_NODE_ROLES,
  PEER_WORKLOAD_CLASSES,
  type PeerNodeRole,
  PeerWorkloadClass,
} from "./enums-federation";

describe("PEER_NODE_ROLES", () => {
  test("advertises exactly instance and relay", () => {
    expect([...PEER_NODE_ROLES,],).toEqual(["instance", "relay",],);
    const role: PeerNodeRole = PEER_NODE_ROLES[1]!;
    expect(role,).toBe("relay",);
  });

  test("stays in sync with the 032 mesh role check", () => {
    expect(PEER_NODE_ROLES,).toContain("instance",);
    expect(PEER_NODE_ROLES.length,).toBe(2,);
  });
});

describe("relay workload class", () => {
  test("relay is a first-class workload class", () => {
    expect(PeerWorkloadClass.Relay,).toBe("relay",);
    expect(PEER_WORKLOAD_CLASSES,).toContain("relay",);
  });

  test("iteration order follows the definition order", () => {
    expect([...PEER_WORKLOAD_CLASSES,],).toEqual(Object.values(PeerWorkloadClass,),);
  });
});
