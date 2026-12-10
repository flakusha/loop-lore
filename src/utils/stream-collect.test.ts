// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { collectStream, } from "./stream-collect";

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
});
