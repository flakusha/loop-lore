import { describe, expect, test, } from "bun:test";
import {
  buildImageGenOptionsBody,
  IMAGE_GEN_OPTION_DEFAULTS,
  IMAGE_GEN_OPTIONS_STORAGE_PREFIX,
  imageGenOptions,
  imageGenOptionsFrom,
  imageGenOptionsKey,
  loadImageGenOptions,
  mergeImageGenOptions,
  saveImageGenOptions,
} from "./image-gen-options";

const FULL = {
  size: "768x768",
  width: 512,
  height: 640,
  steps: 24,
  cfgScale: 6.5,
  seed: 42,
  sampler_name: "euler",
  scheduler: "karras",
  negative_prompt: "blurry",
  n: 3,
  output_format: "PNG",
};

describe("buildImageGenOptionsBody", () => {
  test("omits every default field", () => {
    expect(buildImageGenOptionsBody(IMAGE_GEN_OPTION_DEFAULTS,),).toEqual({},);
  });

  test("forwards every selected field", () => {
    expect(buildImageGenOptionsBody(FULL,),).toEqual({
      width: 512,
      height: 640,
      steps: 24,
      cfgScale: 6.5,
      seed: 42,
      sampler_name: "euler",
      scheduler: "karras",
      negative_prompt: "blurry",
      n: 3,
      output_format: "png",
    },);
  });

  test("omits empty strings instead of sending them", () => {
    expect(
      buildImageGenOptionsBody({
        ...IMAGE_GEN_OPTION_DEFAULTS,
        sampler_name: "  ",
        scheduler: "",
        negative_prompt: " ",
        output_format: "",
      },),
    ).toEqual({},);
  });

  test("clamps n to 1..4 as a UX hint and omits the default", () => {
    expect(buildImageGenOptionsBody({ n: 9, },),).toEqual({ n: 4, },);
    expect(buildImageGenOptionsBody({ n: 2.7, },),).toEqual({ n: 2, },);
    expect(buildImageGenOptionsBody({ n: 1, },),).toEqual({},);
    expect(buildImageGenOptionsBody({ n: 0, },),).toEqual({},);
  });

  test("prefers numeric dimensions over size", () => {
    expect(buildImageGenOptionsBody({ size: "768x768", width: 512, },),).toEqual({ width: 512, },);
    expect(buildImageGenOptionsBody({ size: "768x768", },),).toEqual({ size: "768x768", },);
  });

  test("drops non-finite and non-positive numerics", () => {
    expect(
      buildImageGenOptionsBody({
        width: 0,
        steps: Number.NaN,
        cfgScale: -1,
        seed: Number.POSITIVE_INFINITY,
      },),
    ).toEqual({},);

    expect(buildImageGenOptionsBody({ seed: 0, cfgScale: 4.5, },),).toEqual({ seed: 0, cfgScale: 4.5, },);
  });

  test("omits cleared x-model.number inputs instead of sending empty strings", () => {
    expect(
      buildImageGenOptionsBody({
        width: "",
        height: "",
        steps: "",
        cfgScale: "",
        seed: "",
        n: "",
      },),
    ).toEqual({},);
  });
});

describe("mergeImageGenOptions", () => {
  test("keeps the base body and adds only selected options", () => {
    expect(
      mergeImageGenOptions({ chatId: "c1", messageId: "m1", prompt: "paint", }, {
        steps: 20,
        n: 2,
        negative_prompt: "",
      },),
    ).toEqual({ chatId: "c1", messageId: "m1", prompt: "paint", steps: 20, n: 2, },);
  });
});

describe("imageGenOptionsFrom", () => {
  test("reads the sheet off a carrier and yields undefined without it", () => {
    const options = { steps: 12, };
    expect(imageGenOptionsFrom({ _imageGenOptions: options, },),).toBe(options,);
    expect(imageGenOptionsFrom({},),).toBeUndefined();
  });
});

describe("imageGenOptions state", () => {
  test("toggles the sheet and resets to defaults", () => {
    const ctx = {
      _imageGenOptions: { ...IMAGE_GEN_OPTION_DEFAULTS, },
      _imageGenOptionsOpen: false,
      toggleImageGenOptions: imageGenOptions.toggleImageGenOptions,
      clearImageGenOptions: imageGenOptions.clearImageGenOptions,
      persistImageGenOptions: imageGenOptions.persistImageGenOptions,
    };

    ctx.toggleImageGenOptions();
    expect(ctx._imageGenOptionsOpen,).toBe(true,);
    ctx._imageGenOptions.steps = 30;
    ctx.clearImageGenOptions();
    expect(ctx._imageGenOptions,).toEqual(IMAGE_GEN_OPTION_DEFAULTS,);
  });

  test("initializes each component with its own options object", () => {
    const first = { ...imageGenOptions, };
    const second = { ...imageGenOptions, };
    first.initImageGenOptions();
    second.initImageGenOptions();

    first._imageGenOptions.steps = 30;
    expect(second._imageGenOptions.steps,).toBeNull();
  });
});

describe("imageGenOptions persistence", () => {
  function fakeStorage(): Storage {
    const data = new Map<string, string>();
    return {
      clear: () => data.clear(),
      getItem: (key: string,) => data.get(key,) ?? null,
      key: (index: number,) => Array.from(data.keys(),)[index] ?? null,
      get length() {
        return data.size;
      },
      removeItem: (key: string,) => {
        data.delete(key,);
      },
      setItem: (key: string, value: string,) => {
        data.set(key, value,);
      },
    };
  }

  test("reopening the sheet restores the last choice for the chat", () => {
    const original = globalThis.localStorage;
    try {
      Object.defineProperty(globalThis, "localStorage", { value: fakeStorage(), configurable: true, },);
      const first = { ...imageGenOptions, activeChat: "chat-a", };
      first.initImageGenOptions();
      first._imageGenOptions.steps = 30;
      first.persistImageGenOptions();

      const reopened = { ...imageGenOptions, activeChat: "chat-a", };
      reopened.initImageGenOptions();
      expect(reopened._imageGenOptions.steps,).toBe(30,);

      // Another chat keeps its own neutral sheet.
      const otherChat = { ...imageGenOptions, activeChat: "chat-b", };
      otherChat.initImageGenOptions();
      expect(otherChat._imageGenOptions.steps,).toBeNull();
    } finally {
      Object.defineProperty(globalThis, "localStorage", { value: original, configurable: true, },);
    }
  });

  test("a corrupt stored sheet degrades to defaults", () => {
    const storage = fakeStorage();
    storage.setItem(imageGenOptionsKey("chat-a",), "{not json",);
    expect(loadImageGenOptions(storage, "chat-a",),).toEqual(IMAGE_GEN_OPTION_DEFAULTS,);
  });

  test("saveImageGenOptions persists under the per-chat prefixed key", () => {
    const storage = fakeStorage();

    expect(imageGenOptionsKey("chat-a",),).toBe(`${IMAGE_GEN_OPTIONS_STORAGE_PREFIX}:chat-a`,);
    saveImageGenOptions(storage, "chat-a", { steps: 12, },);
    expect(loadImageGenOptions(storage, "chat-a",).steps,).toBe(12,);

    saveImageGenOptions(null, "chat-a", { steps: 99, },);
    expect(loadImageGenOptions(storage, "chat-a",).steps,).toBe(12,);
  });
});
