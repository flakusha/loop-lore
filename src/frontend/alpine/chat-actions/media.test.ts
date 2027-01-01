import { afterEach, expect, expectTypeOf, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../../test-utils/isolate-only";
import { IMAGE_GEN_OPTION_DEFAULTS, type ImageGenOptions, } from "../image-gen-options";
import type { ChatState, } from "../types";
import { media, } from "./media";

import type { ApiFetchMock, Toast, } from "../../tests/test-types";

// ── Mock ../htmx (must precede importing ./media) ──
let calls: { url: string; opts: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

if (ISOLATED) {
  mock.module("../htmx", () => ({
    apiFetch: (async (url: string, opts?: RequestInit,) => {
      calls.push({ url, opts: opts ?? {}, },);
      return handler(url, opts,);
    }) satisfies ApiFetchMock,
  }),);
}

interface MediaMsg {
  id: string;
  content?: string;
  attachments?: {
    type: string;
    assetId: string;
    order?: number;
    caption?: string;
    label?: string;
    url?: string;
    filename?: string;
    mimeType?: string;
    thumbUrl?: string;
    width?: number;
    height?: number;
  }[];
}

interface MediaCtx {
  activeChat: string | null;
  messages: MediaMsg[];
  toasts: Toast[];
  _imageGenerating: Record<string, boolean>;
  _imageCancelled: Record<string, boolean>;
  _imageGenOptions: ImageGenOptions;
  _imagePromptOpen: boolean;
  _imagePromptMessageId: string | null;
  _imagePromptText: string;
  closeImagePrompt: () => void;
  selectMessageImage?: (msgId: string, assetId: string,) => void;
  rememberImagePrompt: (msgId: string, prompt: string,) => void;
  openImagePrompt: (msgId: string,) => void;
  openedPrompts: string[];
  loadGalleryAssets: () => Promise<void>;
  $dispatch?: (event: string, detail?: unknown,) => void;
}

function buildCtx(overrides?: Partial<MediaCtx>,): MediaCtx {
  const ctx: MediaCtx = {
    activeChat: "chat-1",
    messages: [],
    toasts: [],
    _imageGenerating: {},
    _imageCancelled: {},
    _imageGenOptions: { ...IMAGE_GEN_OPTION_DEFAULTS, },
    _imagePromptOpen: false,
    _imagePromptMessageId: null,
    _imagePromptText: "",
    selectMessageImage: () => {},
    rememberImagePrompt: () => {},
    openedPrompts: [],
    openImagePrompt(msgId,) {
      ctx.openedPrompts.push(msgId,);
    },
    closeImagePrompt() {
      ctx._imagePromptOpen = false;
    },
    loadGalleryAssets: async () => {},
    $dispatch: (event, detail,) => {
      if (event === "show-toast") {
        ctx.toasts.push(detail as Toast,);
      }
    },
    ...overrides,
  };

  return ctx;
}

afterEach(() => {
  calls = [];
  handler = async () => Response.json({},);
},);

describeOrSkip("media.generateImageFromMessage", () => {
  test("ChatState carries the edited-prompt override", () => {
    expectTypeOf<ChatState["generateImageFromMessage"]>()
      .toEqualTypeOf<(msgId: string, promptOverride?: string,) => Promise<void>>();
  });

  test("warns when there is no active chat", async () => {
    const ctx = buildCtx({ activeChat: null, },);
    await media.generateImageFromMessage!.call(ctx as never, "m1", "paint",);
    expect(ctx.toasts,).toEqual([{ type: "warning", message: expect.any(String,), },],);
    expect(calls,).toEqual([],);
  });

  test("keeps the edited prompt open when there is no active chat", async () => {
    const ctx = buildCtx({
      activeChat: null,
      _imagePromptOpen: true,
      _imagePromptMessageId: "m1",
      _imagePromptText: "paint",
    },);

    await media.generateImageFromMessage!.call(ctx as never, "m1", "paint",);
    expect(ctx._imagePromptOpen,).toBe(true,);
    expect(ctx._imagePromptText,).toBe("paint",);
    expect(ctx.toasts[0]!.type,).toBe("warning",);
  });

  test("keeps the editor open while a generation is already running", async () => {
    const ctx = buildCtx({
      _imageGenerating: { m1: true, },
      _imagePromptOpen: true,
      _imagePromptMessageId: "m1",
      _imagePromptText: "paint",
    },);

    await media.generateImageFromMessage!.call(ctx as never, "m1", "paint",);
    expect(ctx._imagePromptOpen,).toBe(true,);
    expect(calls,).toEqual([],);
  });

  test("closes the editor once the send is accepted", async () => {
    const ctx = buildCtx({
      messages: [{ id: "m1", content: "", },],
      _imagePromptOpen: true,
      _imagePromptMessageId: "m1",
      _imagePromptText: "paint",
    },);

    await media.generateImageFromMessage!.call(ctx as never, "m1", "paint",);
    expect(ctx._imagePromptOpen,).toBe(false,);
    expect(calls.length,).toBe(1,);
  });

  test("drafts a blank prompt, asks admission, then generates with the draft", async () => {
    const bodies: { prompt?: string; chatId?: string; messageId?: string }[] = [];
    handler = async (_url, opts,) => {
      const body = JSON.parse(String(opts?.body ?? "{}",),) as { prompt?: string };
      bodies.push(body,);
      return bodies.length === 1
        ? Response.json({ requiresConfirmation: true, draft: { prompt: "drafted scene", }, },)
        : Response.json({ data: [], },);
    };

    const ctx = buildCtx({ messages: [{ id: "m1", content: "", },], },);
    const originalConfirm = globalThis.confirm;
    globalThis.confirm = () => true;
    try {
      await media.generateImageFromMessage!.call(ctx as never, "m1", "   ",);
    } finally {
      globalThis.confirm = originalConfirm;
    }

    expect(bodies[0]!.prompt,).toBeUndefined();
    expect(bodies[0]!.chatId,).toBe("chat-1",);
    expect(bodies[0]!.messageId,).toBe("m1",);
    expect(bodies[1]!.prompt,).toBe("drafted scene",);
    expect(ctx._imagePromptText,).toBe("drafted scene",);
  });

  test("keeps the drafted prompt editable when admission is declined", async () => {
    handler = async () => Response.json({ requiresConfirmation: true, draft: { prompt: "drafted scene", }, },);
    const ctx = buildCtx({ messages: [{ id: "m1", content: "", },], },);
    const originalConfirm = globalThis.confirm;
    globalThis.confirm = () => false;
    try {
      await media.generateImageFromMessage!.call(ctx as never, "m1", "",);
    } finally {
      globalThis.confirm = originalConfirm;
    }

    expect(calls.length,).toBe(1,);
    expect(ctx._imagePromptText,).toBe("drafted scene",);
    expect(ctx._imageGenerating.m1,).toBe(false,);
  });

  test("POSTs the edited prompt, appends the returned asset, and toasts on success", async () => {
    let galleryReloads = 0;
    const ctx = buildCtx({
      messages: [{ id: "m1", content: "x".repeat(600,), },],
      loadGalleryAssets: async () => {
        galleryReloads += 1;
      },
    },);

    handler = async () =>
      Response.json({
        data: [{ id: "asset-1", url: "/api/v1/assets/asset-1/raw", filename: "asset-1.png", mimeType: "image/png", },],
      },);

    await media.generateImageFromMessage!.call(ctx as never, "m1", "x".repeat(600,),);
    expect(calls[0]!.url,).toBe("/api/v1/generation/image",);
    expect(calls[0]!.opts.method,).toBe("POST",);
    const body = JSON.parse(String(calls[0]!.opts.body,),) as { prompt: string; chatId: string; messageId: string };
    expect(body.prompt,).toHaveLength(600,);
    expect(body.chatId,).toBe("chat-1",);
    expect(body.messageId,).toBe("m1",);
    expect(ctx.toasts[0]!.type,).toBe("info",);
    expect(galleryReloads,).toBe(1,);
    expect(ctx.messages[0]!.attachments,).toEqual([
      {
        assetId: "asset-1",
        order: 0,
        caption: "",
        label: "generated",
        url: "/api/v1/assets/asset-1/raw",
        thumbUrl: "/api/v1/assets/asset-1/thumb",
        filename: "asset-1.png",
        mimeType: "image/png",
        type: "image",
        width: 0,
        height: 0,
      },
    ],);

    expect(ctx._imageGenerating.m1,).toBe(false,);
  });

  test("selects the appended asset as the active variant", async () => {
    const selected: string[] = [];
    const ctx = buildCtx({
      messages: [{ id: "m1", content: "", },],
      selectMessageImage: (msgId, assetId,) => {
        selected.push(`${msgId}:${assetId}`,);
      },
    },);

    handler = async () =>
      Response.json({ data: [{ id: "asset-9", url: "/api/v1/assets/asset-9/raw", filename: "asset-9.png", },], },);

    await media.generateImageFromMessage!.call(ctx as never, "m1", "paint",);
    expect(selected,).toEqual(["m1:asset-9",],);
  });

  test("forwards the selected image options into the POST body", async () => {
    const ctx = buildCtx({
      messages: [{ id: "m1", content: "paint", },],
      _imageGenOptions: {
        ...IMAGE_GEN_OPTION_DEFAULTS,
        steps: 20,
        cfgScale: 6,
        negative_prompt: "blurry",
        n: 2,
        sampler_name: "euler",
      },
    },);

    handler = async () => Response.json({ data: [], },);

    await media.generateImageFromMessage!.call(ctx as never, "m1", "paint",);
    const body = JSON.parse(String(calls[0]!.opts.body,),) as Record<string, unknown>;
    expect(body,).toMatchObject({ steps: 20, cfgScale: 6, negative_prompt: "blurry", n: 2, sampler_name: "euler", },);
    expect(body.output_format,).toBeUndefined();
  });

  test("dedupes generated assets by assetId", async () => {
    const ctx = buildCtx({
      messages: [{
        id: "m1",
        content: "paint",
        attachments: [{ type: "image", assetId: "asset-1", },],
      },],
    },);

    handler = async () =>
      Response.json({
        data: [
          { id: "asset-1", url: "/api/v1/assets/asset-1/raw", filename: "asset-1.png", },
          { id: "asset-2", url: "/api/v1/assets/asset-2/raw", filename: "asset-2.png", },
        ],
      },);

    await media.generateImageFromMessage!.call(ctx as never, "m1", "paint",);
    expect(ctx.messages[0]!.attachments!.map((a,) => a.assetId),).toEqual(["asset-1", "asset-2",],);
    expect(ctx.messages[0]!.attachments![1]!.order,).toBe(1,);
  });

  test("ignores a second send while one is in flight", async () => {
    const ctx = buildCtx({ messages: [{ id: "m1", content: "paint", },], },);
    let release: (value: Response,) => void = () => {};
    handler = () =>
      new Promise<Response>((resolve,) => {
        release = resolve;
      },);

    const first = media.generateImageFromMessage!.call(ctx as never, "m1", "paint",);
    expect(ctx._imageGenerating.m1,).toBe(true,);
    await media.generateImageFromMessage!.call(ctx as never, "m1", "paint",);
    expect(calls,).toHaveLength(1,);
    release(Response.json({ data: [], },),);
    await first;
    expect(ctx._imageGenerating.m1,).toBe(false,);
  });

  test("treats a cancelled (409) run as informational and clears the busy flag", async () => {
    const ctx = buildCtx({ messages: [{ id: "m1", content: "paint", },], },);
    handler = async () =>
      Promise.reject(Object.assign(new Error("HTTP 409",), {
        status: 409,
        body: { error: "Generation cancelled", },
      },),);

    await media.generateImageFromMessage!.call(ctx as never, "m1", "paint",);
    expect(ctx.toasts,).toEqual([{ type: "info", message: expect.any(String,), },],);
    expect(ctx._imageGenerating.m1,).toBe(false,);
  });

  test("suppresses the 409 notice when the user already cancelled", async () => {
    const ctx = buildCtx({ messages: [{ id: "m1", content: "paint", },], },);
    let release: (error: unknown,) => void = () => {};
    handler = (url,) => {
      if (url === "/api/v1/generation/cancel") { return Promise.resolve(Response.json({ ok: true, },),); }
      return new Promise<Response>((_resolve, reject,) => {
        release = reject;
      },);
    };

    const generating = media.generateImageFromMessage!.call(ctx as never, "m1", "paint",);
    await media.cancelImageGeneration!.call(ctx as never, "m1",);
    release(Object.assign(new Error("HTTP 409",), {
      status: 409,
      body: { error: "Generation cancelled", },
    },),);

    await generating;

    expect(ctx.toasts,).toHaveLength(1,);
    expect(ctx.toasts[0]!.type,).toBe("info",);
    expect(ctx._imageCancelled.m1,).toBeUndefined();
  });

  test("keeps the success toast when the gallery refresh fails", async () => {
    const ctx = buildCtx({
      messages: [{ id: "m1", content: "paint", },],
      loadGalleryAssets: async () => {
        throw new Error("gallery offline",);
      },
    },);

    handler = async () => Response.json({ data: [], },);
    await media.generateImageFromMessage!.call(ctx as never, "m1", "paint",);
    expect(ctx.toasts,).toEqual([{ type: "info", message: expect.any(String,), },],);
    expect(ctx._imageGenerating.m1,).toBe(false,);
  });

  test("cancelImageGeneration POSTs the chat id to the cancel route", async () => {
    const ctx = buildCtx();
    handler = async () => Response.json({ ok: true, },);
    await media.cancelImageGeneration!.call(ctx as never, "m1",);
    expect(calls[0]!.url,).toBe("/api/v1/generation/cancel",);
    expect(calls[0]!.opts.method,).toBe("POST",);
    const body = JSON.parse(String(calls[0]!.opts.body,),) as { chatId: string };
    expect(body.chatId,).toBe("chat-1",);
    expect(ctx.toasts[0]!.type,).toBe("info",);
  });

  test("reports unconfigured generation on 501", async () => {
    const ctx = buildCtx({ messages: [{ id: "m1", content: "paint", },], },);
    handler = async () => Promise.reject(Object.assign(new Error("HTTP 501",), { status: 501, },),);
    await media.generateImageFromMessage!.call(ctx as never, "m1", "paint",);
    expect(ctx.toasts[0]!.type,).toBe("info",);
    expect(ctx.toasts,).toHaveLength(1,);
  });

  test("shows the server error on other failures", async () => {
    const ctx = buildCtx({ messages: [{ id: "m1", content: "paint", },], },);
    handler = async () =>
      Promise.reject(Object.assign(new Error("HTTP 500",), { status: 500, body: { error: "gpu busy", }, },),);

    await media.generateImageFromMessage!.call(ctx as never, "m1", "paint",);
    expect(ctx.toasts,).toEqual([{ type: "error", message: "gpu busy", },],);
  });

  test("falls back to a generic message when the failure body is opaque", async () => {
    const ctx = buildCtx({ messages: [{ id: "m1", content: "paint", },], },);
    handler = async () => Promise.reject(Object.assign(new Error("HTTP 500",), { status: 500, body: {}, },),);
    await media.generateImageFromMessage!.call(ctx as never, "m1", "paint",);
    expect(ctx.toasts[0]!.type,).toBe("error",);
  });

  test("network failures produce an error toast", async () => {
    const ctx = buildCtx({ messages: [{ id: "m1", content: "paint", },], },);
    handler = async () => {
      throw new Error("offline",);
    };

    await media.generateImageFromMessage!.call(ctx as never, "m1", "paint",);
    expect(ctx.toasts[0]!.type,).toBe("error",);
  });

  test("opens the prompt editor instead of sending when no prompt is supplied", async () => {
    const ctx = buildCtx({ messages: [{ id: "m1", content: "paint", },], },);
    await media.generateImageFromMessage!.call(ctx as never, "m1",);
    expect(ctx.openedPrompts,).toEqual(["m1",],);
    expect(calls,).toEqual([],);
  });
},);

describeOrSkip("media.captionMessage", () => {
  test("does nothing when the message does not exist", async () => {
    const ctx = buildCtx();
    await media.captionMessage!.call(ctx as never, "missing",);
    expect(ctx.toasts,).toEqual([],);
    expect(calls,).toEqual([],);
  });

  test("warns when there are no image attachments", async () => {
    const ctx = buildCtx({ messages: [{ id: "m1", attachments: [{ type: "file", assetId: "a", },], },], },);
    await media.captionMessage!.call(ctx as never, "m1",);
    expect(ctx.toasts[0]!.type,).toBe("warning",);
    expect(calls,).toEqual([],);
  });

  test("POSTs the image asset ids on success", async () => {
    const ctx = buildCtx({
      messages: [{
        id: "m1",
        attachments: [
          { type: "image", assetId: "img-1", },
          { type: "file", assetId: "doc-1", },
          { type: "image", assetId: "img-2", },
        ],
      },],
    },);

    handler = async () => Response.json({ ok: true, },);
    await media.captionMessage!.call(ctx as never, "m1",);
    expect(calls[0]!.url,).toBe("/api/v1/generation/caption",);
    const body = JSON.parse(String(calls[0]!.opts.body,),) as { assetIds: string[]; chatId: string };
    expect(body.assetIds,).toEqual(["img-1", "img-2",],);
    expect(body.chatId,).toBe("chat-1",);
    expect(ctx.toasts[0]!.type,).toBe("info",);
  });

  test("reports unconfigured captioning on 501", async () => {
    const ctx = buildCtx({ messages: [{ id: "m1", attachments: [{ type: "image", assetId: "i", },], },], },);
    handler = async () => Promise.reject(Object.assign(new Error("HTTP 501",), { status: 501, },),);
    await media.captionMessage!.call(ctx as never, "m1",);
    expect(ctx.toasts,).toHaveLength(1,);
    expect(ctx.toasts[0]!.type,).toBe("info",);
  });

  test("shows an error toast on other failures and network errors", async () => {
    const ctx = buildCtx({ messages: [{ id: "m1", attachments: [{ type: "image", assetId: "i", },], },], },);
    handler = async () => Promise.reject(Object.assign(new Error("HTTP 500",), { status: 500, body: {}, },),);
    await media.captionMessage!.call(ctx as never, "m1",);
    expect(ctx.toasts[0]!.type,).toBe("error",);
    handler = async () => {
      throw new Error("offline",);
    };

    await media.captionMessage!.call(ctx as never, "m1",);
    expect(ctx.toasts,).toHaveLength(2,);
    expect(ctx.toasts[1]!.type,).toBe("error",);
  });
},);
