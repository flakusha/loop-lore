import { describe, expect, test, } from "bun:test";
import { getBuffer, getOrCreateBuffer, removeBuffer, scheduleBufferCleanup, StreamBuffer, } from "./stream-buffer";

describe("StreamBuffer", () => {
  test("append assigns incrementing sequence and stores event", () => {
    const buf = new StreamBuffer();
    const seq = buf.append("stream-update", { html: "<p>hi</p>", },);
    expect(seq,).toBe(0,);
    expect(buf.currentSequence,).toBe(1,);
    expect(buf.isEmpty,).toBe(false,);
    expect(buf.replay(),).toEqual([{ type: "stream-update", html: "<p>hi</p>", sequence: 0, },],);
  });

  test("append round-trips the markdown text through replay", () => {
    const buf = new StreamBuffer();
    buf.append("stream-update", { html: "<p>hi</p>", text: "**hi**", },);
    buf.append("stream-update", { html: "<p>plain</p>", },);
    expect(buf.replay(),).toEqual([
      { type: "stream-update", html: "<p>hi</p>", text: "**hi**", sequence: 0, },
      { type: "stream-update", html: "<p>plain</p>", sequence: 1, },
    ],);
  });

  test("append delivers text to live subscribers and counts it against the byte budget", () => {
    const buf = new StreamBuffer();
    const seen: { html: string; text?: string }[] = [];
    const unsub = buf.subscribe((e,) => {
      seen.push({ html: e.html, text: e.text, },);
    },);

    buf.append("stream-update", { html: "<p>x</p>", text: "raw x", },);
    expect(seen,).toEqual([{ html: "<p>x</p>", text: "raw x", },],);
    unsub();

    // text length participates in MAX_BYTES trimming: one huge text event is
    // enough to evict everything (trim loop pops until under budget).
    const tiny = new StreamBuffer();
    tiny.append("stream-update", { html: "keep", },);
    tiny.append("stream-update", { html: "h", text: "x".repeat(1_048_576,), },);
    expect(tiny.isEmpty,).toBe(true,);
    expect(tiny.currentSequence,).toBe(2,);
  });

  test("notifies live subscribers on append", () => {
    const buf = new StreamBuffer();
    const seen: string[] = [];
    const unsub = buf.subscribe((e,) => {
      seen.push(e.html,);
    },);

    buf.append("stream-update", { html: "a", },);
    buf.append("stream-done", { html: "{}", },);
    expect(seen,).toEqual(["a", "{}",],);
    unsub();
    buf.append("stream-update", { html: "b", },);
    expect(seen,).toEqual(["a", "{}",],);
  });

  test("trims oldest when over MAX_EVENTS (count)", () => {
    const buf = new StreamBuffer();
    for (let i = 0; i < 501; i++) {
      buf.append("stream-update", { html: `e${i}`, },);
    }

    expect(buf.replay().length,).toBe(500,);
    // Oldest (sequence 0) was evicted
    expect(buf.replay(0,)[0]?.sequence,).toBe(1,);
  });

  test("trims oldest when over MAX_BYTES", () => {
    const buf = new StreamBuffer();
    const huge = "x".repeat(1_200_000,); // > 1 MB
    buf.append("stream-update", { html: huge, },);
    // Single oversized event is evicted immediately
    expect(buf.isEmpty,).toBe(true,);
  });

  test("replay filters by fromSequence", () => {
    const buf = new StreamBuffer();
    buf.append("a", { html: "1", },);
    buf.append("b", { html: "2", },);
    buf.append("c", { html: "3", },);
    expect(buf.replay(1,).map((e,) => e.html),).toEqual(["2", "3",],);
  });

  test("signalDone marks done and notifies", () => {
    const buf = new StreamBuffer();
    let done = false;
    let live = false;
    buf.subscribe(
      () => void 0,
      () => (done = true),
      () => (live = true),
    );

    buf.signalDone();
    expect(buf.isDone,).toBe(true,);
    expect(done,).toBe(true,);
    expect(live,).toBe(false,);
  });

  test("signalError records error and notifies", () => {
    const buf = new StreamBuffer();
    let err = "";
    buf.subscribe(
      () => void 0,
      () => void 0,
      (e,) => (err = e),
    );

    buf.signalError("boom",);
    expect(buf.hasError,).toBe("boom",);
    expect(err,).toBe("boom",);
  });
});

describe("global stream buffer store", () => {
  test("getOrCreateBuffer returns a stable instance", () => {
    const a = getOrCreateBuffer("chat-x",);
    const b = getOrCreateBuffer("chat-x",);
    expect(a,).toBe(b,);
    a.append("stream-update", { html: "z", },);
    expect(b.replay()[0]?.html,).toBe("z",);
    removeBuffer("chat-x",);
  });

  test("getBuffer is undefined before creation", () => {
    expect(getBuffer("never-made",),).toBeUndefined();
  });

  test("removeBuffer drops the chat", () => {
    getOrCreateBuffer("chat-y",).append("stream-update", { html: "q", },);
    removeBuffer("chat-y",);
    expect(getBuffer("chat-y",),).toBeUndefined();
  });

  test("scheduleBufferCleanup removes the buffer after the ttl", async () => {
    getOrCreateBuffer("chat-z",);
    scheduleBufferCleanup("chat-z", 0,);
    await new Promise((resolve,) => setTimeout(resolve, 10,));
    expect(getBuffer("chat-z",),).toBeUndefined();
  });
});
