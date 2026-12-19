import { describe, expect, test, } from "bun:test";
import { mediaVariants, type MediaVariantsState, } from "./media-variants";

interface TestAttachment {
  assetId: string;
  order: number;
  label: string;
  type: string;
  url: string;
  filename: string;
  caption: string;
  mimeType: string;
  width: number;
  height: number;
}

interface TestCtx extends MediaVariantsState {
  activeChat: string | null;
  previewMediaAsset: { id?: string } | null;
  messages: { id: string; attachments?: TestAttachment[] }[];
  sent: { msgId: string; prompt?: string }[];
  generateImageFromMessage(msgId: string, prompt?: string,): Promise<void>;
}

function attachment(assetId: string, type = "image",): TestAttachment {
  return {
    assetId,
    order: 0,
    label: "generated",
    type,
    url: `/assets/${assetId}`,
    filename: `${assetId}.png`,
    caption: "",
    mimeType: "image/png",
    width: 0,
    height: 0,
  };
}

function makeCtx(): TestCtx {
  const ctx = {
    activeChat: "chat-1",
    previewMediaAsset: null,
    messages: [],
    sent: [] as { msgId: string; prompt?: string }[],
    generateImageFromMessage: async (msgId: string, prompt?: string,) => {
      ctx.sent.push({ msgId, prompt, },);
    },
  };

  const instance = ctx as unknown as TestCtx;
  Object.assign(instance, mediaVariants,);
  // Same hook chatState() runs: claim per-instance copies of the shared objects.
  instance.initMediaVariants();

  return instance;
}

describe("media variants", () => {
  test("keeps only image attachments", () => {
    const ctx = makeCtx();
    const msg = { id: "m1", attachments: [attachment("a1",), attachment("voice", "audio",), attachment("a2",),], };
    expect(ctx.messageImages(msg,).map((a,) => a.assetId),).toEqual(["a1", "a2",],);
  });

  test("defaults to the first image and no-ops without attachments", () => {
    const ctx = makeCtx();
    expect(ctx.messageImages({ id: "m0", },),).toEqual([],);
    expect(ctx.activeMessageImage({ id: "m0", },),).toBeNull();
    ctx.stepMessageImage({ id: "m0", }, 1,);
    const msg = { id: "m1", attachments: [attachment("a1",),], };
    expect(ctx.activeMessageImage(msg,)?.assetId,).toBe("a1",);
  });

  test("steps through images with wraparound", () => {
    const ctx = makeCtx();
    const msg = { id: "m1", attachments: [attachment("a1",), attachment("a2",), attachment("a3",),], };
    expect(ctx.activeMessageImage(msg,)?.assetId,).toBe("a1",);
    ctx.stepMessageImage(msg, 1,);
    expect(ctx.activeMessageImage(msg,)?.assetId,).toBe("a2",);
    ctx.stepMessageImage(msg, -1,);
    ctx.stepMessageImage(msg, -1,);
    expect(ctx.activeMessageImage(msg,)?.assetId,).toBe("a3",);
  });

  test("keeps variants separate per instance and message", () => {
    const first = makeCtx();
    const second = makeCtx();
    const msg = { id: "m1", attachments: [attachment("a1",), attachment("a2",),], };
    first.openMessageImage(msg, attachment("a1",),);
    first.stepMessageImage(msg, 1,);
    first.rememberImagePrompt("m1", "paint",);
    expect(first.activeMessageImage(msg,)?.assetId,).toBe("a2",);
    expect(second.activeMessageImage(msg,)?.assetId,).toBe("a1",);
    expect(second._lastImagePrompt.m1,).toBeUndefined();
    expect(second._previewImages,).toBeNull();
    // Production init copies the objects, so the shared slice stays untouched.
    expect(mediaVariants._imageVariantIndex,).toEqual({},);
    expect(mediaVariants._lastImagePrompt,).toEqual({},);
    expect(mediaVariants._previewImages,).toBeNull();
  });

  test("preview navigation mirrors the pick and close clears it", () => {
    const ctx = makeCtx();
    const msg = { id: "m1", attachments: [attachment("a1",), attachment("a2",),], };
    ctx.openMessageImage(msg, attachment("a2",),);
    expect(ctx.previewMediaAsset?.id,).toBe("a2",);
    expect(ctx._previewImages?.length,).toBe(2,);
    ctx.stepPreviewImage(1,);
    expect(ctx.previewMediaAsset?.id,).toBe("a1",);
    expect(ctx.activeMessageImage(msg,)?.assetId,).toBe("a1",);
    ctx.closeMediaPreview();
    expect(ctx.previewMediaAsset,).toBeNull();
    expect(ctx._previewImages,).toBeNull();
  });

  test("regenerate reuses the last prompt or opens the editor without one", async () => {
    const ctx = makeCtx();
    await ctx.regenerateMessageImage("m1",);
    expect(ctx.sent,).toEqual([{ msgId: "m1", prompt: undefined, },],);
    ctx.rememberImagePrompt("m1", "paint a castle",);
    await ctx.regenerateMessageImage("m1",);
    expect(ctx.sent.at(-1,),).toEqual({ msgId: "m1", prompt: "paint a castle", },);
  });

  test("selectMessageImage activates a known asset and ignores unknown ones", () => {
    const ctx = makeCtx();
    const msg = { id: "m1", attachments: [attachment("a1",), attachment("a2",),], };
    ctx.messages = [msg,];
    ctx.selectMessageImage("m1", "a2",);
    expect(ctx.activeMessageImage(msg,)?.assetId,).toBe("a2",);
    ctx.selectMessageImage("m1", "missing",);
    expect(ctx.activeMessageImage(msg,)?.assetId,).toBe("a2",);
  });
});
