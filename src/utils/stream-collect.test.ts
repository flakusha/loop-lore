// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { collectStream, STREAM_TRUNCATION_MARKER, } from "./stream-collect";

function streamOf(chunks: string[],): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller,) {
      for (const chunk of chunks) { controller.enqueue(encoder.encode(chunk,),); }
      controller.close();
    },
  },);
}

describe("collectStream", () => {
  test("collects every chunk into text", async () => {
    const collector = collectStream(streamOf(["hello ", "world",],),);
    await collector.done;
    expect(collector.text(),).toBe("hello world",);
  });

  test("a null stream yields empty text and a no-op stop", async () => {
    const collector = collectStream(null,);
    await collector.done;
    expect(collector.text(),).toBe("",);
    collector.stop();
    expect(collector.text(),).toBe("",);
  });

  test("stop keeps bytes already decoded", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller,) {
        controller.enqueue(encoder.encode("partial",),);
        // Never closes: the collector must rely on stop() to finish.
      },
    },);

    const collector = collectStream(stream,);
    await Bun.sleep(5,);
    collector.stop();
    await collector.done;
    expect(collector.text(),).toBe("partial",);
  });

  test("over-cap output is capped plus marker and the stream is fully drained", async () => {
    const encoder = new TextEncoder();
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller,) {
        pulled += 1;
        if (pulled > 10) {
          controller.close();
          return;
        }

        controller.enqueue(encoder.encode("0123456789",),);
      },
    },);

    const collector = collectStream(stream, { maxChars: 25, },);
    await collector.done;
    // Producer ran to close: draining continued past the cap, never blocking.
    expect(pulled,).toBe(11,);
    const text = collector.text();
    expect(text.length,).toBeLessThanOrEqual(25 + STREAM_TRUNCATION_MARKER.length,);
    expect(text.startsWith("0123456789",),).toBe(true,);
    expect(text.endsWith(STREAM_TRUNCATION_MARKER,),).toBe(true,);
  });

  test("under-cap and at-cap output is unchanged (no marker)", async () => {
    const under = collectStream(streamOf(["hello ", "world",],), { maxChars: 100, },);
    await under.done;
    expect(under.text(),).toBe("hello world",);

    const atCap = collectStream(streamOf(["hello ", "world",],), { maxChars: 11, },);
    await atCap.done;
    expect(atCap.text(),).toBe("hello world",);
  });
});
