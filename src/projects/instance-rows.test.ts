// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { parseCaps, toInstanceProject, } from "./instance-rows";

describe("parseCaps", () => {
  it("decodes a JSON array of strings", () => {
    expect(parseCaps('["read","gossip"]',),).toEqual(["read", "gossip",],);
    expect(parseCaps("[]",),).toEqual([],);
  });

  it("keeps only string entries from a mixed array", () => {
    expect(parseCaps('[1,"read",null,{"x":1},["y"],"gossip"]',),).toEqual(["read", "gossip",],);
  });

  it("returns an empty list for malformed JSON", () => {
    expect(parseCaps("not json",),).toEqual([],);
    expect(parseCaps("",),).toEqual([],);
  });

  it("returns an empty list when the stored JSON is not an array", () => {
    expect(parseCaps('{"read":true}',),).toEqual([],);
    expect(parseCaps('"read"',),).toEqual([],);
    expect(parseCaps("null",),).toEqual([],);
    expect(parseCaps("42",),).toEqual([],);
  });
});

describe("toInstanceProject", () => {
  it("maps snake_case registry columns to the wire shape and decodes caps", () => {
    expect(
      toInstanceProject({
        instance_id: "inst-1",
        project_id: "proj-1",
        caps: '["read","write"]',
        last_heartbeat_at: "2026-12-25T00:00:00.000Z",
      },),
    ).toEqual({
      instanceId: "inst-1",
      projectId: "proj-1",
      caps: ["read", "write",],
      lastHeartbeatAt: "2026-12-25T00:00:00.000Z",
    },);
  });

  it("falls back to empty caps when the stored JSON is garbage", () => {
    const row = toInstanceProject({ instance_id: "i", project_id: "p", caps: "{oops", last_heartbeat_at: "t", },);
    expect(row.caps,).toEqual([],);
  });
});
