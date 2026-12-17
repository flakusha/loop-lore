import { afterEach, describe, expect, test, } from "bun:test";
import { mediaVariants, type MediaVariantsState, rememberImagePrompt, } from "./media-variants";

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

  Object.assign(ctx, mediaVariants, {
    _imageVariantIndex: {},
    _previewImages: null,
    _previewImageIndex: 0,
    _previewMessageId: null,
  },);

  return ctx as unknown as TestCtx;
}

const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage",);

function installStorage(): Map<string, string> {
  const map = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      getItem: (key: string,) => map.get(key,) ?? null,
      setItem: (key: string, value: string,) => {
        map.set(key, value,);
      },
      removeItem: (key: string,) => {
        map.delete(key,);
      },
      clear: () => {
        map.clear();
      },
      key: () => null,
      length: 0,
    },
  },);

  return map;
}

afterEach(() => {
  if (storageDescriptor) {
    Object.defineProperty(globalThis, "localStorage", storageDescriptor,);
  } else {
    Reflect.deleteProperty(globalThis, "localStorage",);
  }
},);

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

  test("steps through images with wraparound and persists the pick", () => {
    const map = installStorage();
    const ctx = makeCtx();
    const msg = { id: "m1", attachments: [attachment("a1",), attachment("a2",), attachment("a3",),], };
    expect(ctx.activeMessageImage(msg,)?.assetId,).toBe("a1",);
    ctx.stepMessageImage(msg, 1,);
    expect(ctx.activeMessageImage(msg,)?.assetId,).toBe("a2",);
    expect(map.get("loop-lore:image-variant:chat-1:m1",),).toBe("a2",);
    ctx.stepMessageImage(msg, -1,);
    ctx.stepMessageImage(msg, -1,);
    expect(ctx.activeMessageImage(msg,)?.assetId,).toBe("a3",);
  });

  test("restores the persisted pick on a fresh state", () => {
    const map = installStorage();
    map.set("loop-lore:image-variant:chat-1:m1", "a3",);
    const ctx = makeCtx();
    const msg = { id: "m1", attachments: [attachment("a1",), attachment("a2",), attachment("a3",),], };
    expect(ctx.activeMessageImage(msg,)?.assetId,).toBe("a3",);
  });

  test("preview navigation mirrors the pick and close clears it", () => {
    const map = installStorage();
    const ctx = makeCtx();
    const msg = { id: "m1", attachments: [attachment("a1",), attachment("a2",),], };
    ctx.openMessageImage(msg, attachment("a2",),);
    expect(ctx.previewMediaAsset?.id,).toBe("a2",);
    expect(ctx._previewImages?.length,).toBe(2,);
    ctx.stepPreviewImage(1,);
    expect(ctx.previewMediaAsset?.id,).toBe("a1",);
    expect(map.get("loop-lore:image-variant:chat-1:m1",),).toBe("a1",);
    ctx.closeMediaPreview();
    expect(ctx.previewMediaAsset,).toBeNull();
    expect(ctx._previewImages,).toBeNull();
  });

  test("regenerate reuses the last prompt or opens the editor without one", async () => {
    const map = installStorage();
    const ctx = makeCtx();
    await ctx.regenerateMessageImage("m1",);
    expect(ctx.sent,).toEqual([{ msgId: "m1", prompt: undefined, },],);
    rememberImagePrompt("chat-1", "m1", "paint a castle",);
    expect(map.get("loop-lore:image-prompt:chat-1:m1",),).toBe("paint a castle",);
    await ctx.regenerateMessageImage("m1",);
    expect(ctx.sent.at(-1,),).toEqual({ msgId: "m1", prompt: "paint a castle", },);
  });

  test("selectMessageImage activates a known asset and ignores unknown ones", () => {
    const map = installStorage();
    const ctx = makeCtx();
    const msg = { id: "m1", attachments: [attachment("a1",), attachment("a2",),], };
    ctx.messages = [msg,];
    ctx.selectMessageImage("m1", "a2",);
    expect(ctx.activeMessageImage(msg,)?.assetId,).toBe("a2",);
    expect(map.get("loop-lore:image-variant:chat-1:m1",),).toBe("a2",);
    ctx.selectMessageImage("m1", "missing",);
    expect(ctx.activeMessageImage(msg,)?.assetId,).toBe("a2",);
  });
});
