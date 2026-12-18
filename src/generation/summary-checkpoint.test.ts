import { describe, expect, it, } from "bun:test";
import {
  branchPrefixHash,
  branchPrefixHashAt,
  buildCheckpoint,
  checkpointFromMetadata,
  type CheckpointMessageInput,
  findValidCheckpoint,
  isCheckpointValid,
  MAX_CHECKPOINT_SUMMARY_CHARS,
  SUMMARY_CHECKPOINT_METADATA_KEY,
  type SummaryCheckpoint,
  withCheckpointMetadata,
} from "./summary-checkpoint";

/**
 * @param id
 * @param content
 */
function m(id: string, content: string,): CheckpointMessageInput {
  return { id, content, };
}

const walk = [
  m("m1", "alpha",),
  m("m2", "bravo",),
  m("m3", "charlie",),
  m("m4", "delta",),
];

/**
 * Stamp `checkpoint` onto its anchor message's metadata, as the future
 * DB write would.
 * @param messages
 * @param checkpoint
 */
function stamped(
  messages: CheckpointMessageInput[],
  checkpoint: SummaryCheckpoint,
): CheckpointMessageInput[] {
  return messages.map((msg,) =>
    msg.id === checkpoint.anchorMessageId
      ? { ...msg, metadata: withCheckpointMetadata(msg.metadata, checkpoint,), }
      : msg
  );
}

describe("branchPrefixHash", () => {
  it("is stable for the same ordered prefix", () => {
    const again = walk.map((msg,) => ({ ...msg, }));
    expect(branchPrefixHash(walk,),).toBe(branchPrefixHash(again,),);
    expect(branchPrefixHash([],),).toBe(branchPrefixHash([],),);
  });

  it("changes when order changes", () => {
    const reordered = [m("m2", "bravo",), m("m1", "alpha",), m("m3", "charlie",), m("m4", "delta",),];
    expect(branchPrefixHash(reordered,),).not.toBe(branchPrefixHash(walk,),);
  });

  it("detects an in-place edit at the same id", () => {
    const edited = walk.map((msg,) => msg.id === "m2" ? m("m2", "EDITED",) : msg);
    expect(branchPrefixHash(edited,),).not.toBe(branchPrefixHash(walk,),);
  });

  it("detects an inserted message", () => {
    const inserted = [m("m1", "alpha",), m("mx", "extra",), ...walk.slice(1,),];
    expect(branchPrefixHash(inserted,),).not.toBe(
      branchPrefixHash(walk,),
    );
  });

  it("detects a swipe variant (new id, same content)", () => {
    const swiped = [m("m1", "alpha",), m("m2-variant", "bravo",), m("m3", "charlie",), m("m4", "delta",),];
    expect(branchPrefixHash(swiped,),).not.toBe(branchPrefixHash(walk,),);
  });

  it("prefix-at-anchor ignores divergence after the anchor", () => {
    expect(branchPrefixHashAt(walk, "m2",),).toBe(
      branchPrefixHash(walk.slice(0, 2,),),
    );

    const forkedTail = [walk[0]!, walk[1]!, m("m3-fork", "other path",),];
    expect(branchPrefixHashAt(forkedTail, "m2",),).toBe(
      branchPrefixHashAt(walk, "m2",),
    );

    expect(branchPrefixHashAt(walk, "not-on-walk",),).toBeNull();
  });
});

describe("checkpoint validity", () => {
  it("is valid against its own prefix hash and invalid against another", () => {
    const cp = buildCheckpoint(walk, "m2", "m1", "summary of m1..m2",);
    expect(cp.spanStartId,).toBe("m1",);
    expect(cp.spanEndId,).toBe("m2",);
    expect(isCheckpointValid(cp, branchPrefixHashAt(walk, "m2",) ?? "",),).toBe(true,);
    expect(isCheckpointValid(cp, branchPrefixHash(walk,),),).toBe(false,);
  });

  it("stays valid when the branch diverges after the anchor", () => {
    const cp = buildCheckpoint(walk, "m2", "m1", "summary",);
    const forked = [m("m1", "alpha",), m("m2", "bravo",), m("m3-fork", "different",), m("m4-fork", "tail",),];
    expect(findValidCheckpoint(stamped(walk, cp,),),).toEqual(cp,);
    expect(findValidCheckpoint(stamped(forked, cp,),),).toEqual(cp,);
  });

  it("is invalidated by an edit inside its span, earlier checkpoint survives", () => {
    const cp1 = buildCheckpoint(walk, "m2", "m1", "first span",);
    const cp2 = buildCheckpoint(walk, "m4", "m3", "second span",);
    const both = stamped(stamped(walk, cp1,), cp2,);
    expect(findValidCheckpoint(both,)?.anchorMessageId,).toBe("m4",);

    const edited = both.map((msg,) => msg.id === "m3" ? { ...m("m3", "EDITED",), metadata: msg.metadata, } : msg);
    // m3 is inside cp2's prefix but after cp1's anchor: cp1 stays valid.
    expect(findValidCheckpoint(edited,)?.anchorMessageId,).toBe("m2",);

    const editedEarly = both.map((msg,) => msg.id === "m1" ? { ...m("m1", "EDITED",), metadata: msg.metadata, } : msg);
    expect(findValidCheckpoint(editedEarly,),).toBeNull();
  });

  it("skips other-branch checkpoints without touching them", () => {
    const otherBranch = buildCheckpoint(
      walk,
      "m2",
      "m1",
      "other branch summary",
      "branch-b",
    );

    const messages = stamped(walk, otherBranch,);
    expect(findValidCheckpoint(messages, "branch-a",),).toBeNull();
    expect(findValidCheckpoint(messages, "branch-b",),).toEqual(otherBranch,);
    // Untouched by construction: the stamped metadata is byte-identical.
    expect(messages[1]?.metadata,).toBe(
      withCheckpointMetadata(undefined, otherBranch,),
    );
  });

  it("ignores a checkpoint stamped on a non-anchor message", () => {
    const cp = buildCheckpoint(walk, "m2", "m1", "summary",);
    const misplaced = walk.map((msg,) =>
      msg.id === "m3"
        ? { ...msg, metadata: withCheckpointMetadata(msg.metadata, cp,), }
        : msg
    );

    expect(findValidCheckpoint(misplaced,),).toBeNull();
  });

  it("throws when building for an anchor off the walk", () => {
    expect(() => buildCheckpoint(walk, "ghost", "m1", "summary",)).toThrow(
      "not on branch walk",
    );
  });
});

describe("metadata blob + cap", () => {
  it("caps the summary at build and at stamp/read time", () => {
    const long = "x".repeat(MAX_CHECKPOINT_SUMMARY_CHARS + 500,);
    const cp = buildCheckpoint(walk, "m2", "m1", long,);
    expect(cp.summary.length,).toBe(MAX_CHECKPOINT_SUMMARY_CHARS,);

    const oversized = { ...cp, summary: long, };
    const meta = withCheckpointMetadata(null, oversized,);
    expect(checkpointFromMetadata(meta,)?.summary.length,).toBe(
      MAX_CHECKPOINT_SUMMARY_CHARS,
    );
  });

  it("round-trips and preserves sibling metadata keys", () => {
    const cp = buildCheckpoint(walk, "m3", "m1", "span summary", "branch-a",);
    const meta = withCheckpointMetadata(
      JSON.stringify({ quality: { presetName: "p", }, },),
      cp,
    );

    const parsed = JSON.parse(meta,) as Record<string, unknown>;
    expect(parsed.quality,).toEqual({ presetName: "p", },);
    expect(parsed[SUMMARY_CHECKPOINT_METADATA_KEY],).toBeDefined();
    expect(checkpointFromMetadata(meta,),).toEqual(cp,);
  });

  it("returns null for absent or malformed blobs", () => {
    expect(checkpointFromMetadata(null,),).toBeNull();
    expect(checkpointFromMetadata(undefined,),).toBeNull();
    expect(checkpointFromMetadata("not json",),).toBeNull();
    expect(checkpointFromMetadata("{}",),).toBeNull();
    expect(
      checkpointFromMetadata(
        JSON.stringify({ summary_checkpoint: { anchorMessageId: "m1", }, },),
      ),
    ).toBeNull();
  });
});
