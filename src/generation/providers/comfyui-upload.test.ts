// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ComfyUI upload tests - POST multipart to /upload/image with overwrite,
 * surface the stored filename, keep the ordered multi-image set in position
 * order, and fail loudly on errors.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { createLogger, } from "../../logger";
import { ComfyUIClient, } from "./comfyui";
import { uploadImagesToComfy, uploadMaskToComfy, } from "./comfyui-upload";

createLogger({ level: "error", },);

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1,],);

interface Captured {
  url: string;
  form: FormData | null;
}

function stubUpload(response: () => Response,): { captured: Captured; restore: () => void } {
  const captured: Captured = { url: "", form: null, };
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
    captured.url = String(input,);
    captured.form = (init?.body as FormData) ?? null;
    return response();
  }) as unknown as typeof fetch;

  return {
    captured,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

interface SequenceStub {
  forms: Array<FormData | null>;
  urls: string[];
  restore: () => void;
}

/** Stub fetch with a queue of responses, capturing each request in order. */
function stubUploadSequence(responses: Array<() => Response>,): SequenceStub {
  const forms: Array<FormData | null> = [];
  const urls: string[] = [];
  const original = globalThis.fetch;
  let call = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
    urls.push(String(input,),);
    forms.push((init?.body as FormData) ?? null,);
    const respond = responses[call];
    call += 1;
    if (!respond) { throw new Error("stubUploadSequence ran out of scripted responses",); }
    return respond();
  }) as unknown as typeof fetch;

  return {
    forms,
    urls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

function named(name: string,): () => Response {
  return () => new Response(JSON.stringify({ name, subfolder: "", type: "input", },),);
}

function client(): ComfyUIClient {
  return new ComfyUIClient({ baseUrl: "http://127.0.0.1:8188", timeout: 5_000, },);
}

describe("ComfyUIClient.uploadImage", () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => {
    for (const fn of cleanup.splice(0,)) { fn(); }
  },);

  test("posts the image with overwrite and returns the stored name", async () => {
    const { captured, restore, } = stubUpload(
      () => new Response(JSON.stringify({ name: "matting-1.png", subfolder: "", type: "input", },),),
    );

    cleanup.push(restore,);

    const name = await client().uploadImage(Buffer.from(PNG,), "matting-1.png",);

    expect(name,).toBe("matting-1.png",);
    expect(captured.url,).toBe("http://127.0.0.1:8188/upload/image",);
    expect(captured.form?.get("overwrite",),).toBe("true",);
    const file = captured.form?.get("image",);
    expect(file,).toBeInstanceOf(File,);
    expect((file as File).name,).toBe("matting-1.png",);
  });

  test("throws with the HTTP status on failure", async () => {
    const { restore, } = stubUpload(() => new Response("denied", { status: 500, },));
    cleanup.push(restore,);
    await expect(client().uploadImage(Buffer.from(PNG,), "x.png",),).rejects.toThrow(
      "upload failed [500]",
    );
  });

  test("throws when the response has no filename", async () => {
    const { restore, } = stubUpload(() => new Response(JSON.stringify({},),));
    cleanup.push(restore,);
    await expect(client().uploadImage(Buffer.from(PNG,), "x.png",),).rejects.toThrow(
      "no filename",
    );
  });
});

describe("uploadImagesToComfy", () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => {
    for (const fn of cleanup.splice(0,)) { fn(); }
  },);

  test("uploads three images sequentially and preserves set position order", async () => {
    const stub = stubUploadSequence([
      named("stored-a.png",),
      named("stored-b.png",),
      named("stored-c.png",),
    ],);

    cleanup.push(stub.restore,);

    const stored = await uploadImagesToComfy("http://127.0.0.1:8188", {
      timeoutMs: 5_000,
      images: [
        { buffer: Buffer.from(PNG,), filename: "ref-a.png", },
        { buffer: Buffer.from(PNG,), filename: "ref-b.png", },
        { buffer: Buffer.from(PNG,), filename: "ref-c.png", },
      ],
    },);

    expect(stored,).toEqual(["stored-a.png", "stored-b.png", "stored-c.png",],);
    expect(stub.urls,).toEqual([
      "http://127.0.0.1:8188/upload/image",
      "http://127.0.0.1:8188/upload/image",
      "http://127.0.0.1:8188/upload/image",
    ],);

    const partNames = stub.forms.map((form,) => (form?.get("image",) as File).name);
    expect(partNames,).toEqual(["ref-a.png", "ref-b.png", "ref-c.png",],);
    for (const form of stub.forms) {
      expect(form?.get("overwrite",),).toBe("true",);
      expect(form?.has("original_ref",),).toBe(false,);
    }
  });

  test("maps each position to the backend-reported stored name, not the input name", async () => {
    const stub = stubUploadSequence([named("server-renamed.png",), named("server-renamed-2.png",),],);
    cleanup.push(stub.restore,);

    const stored = await uploadImagesToComfy("http://127.0.0.1:8188", {
      timeoutMs: 5_000,
      images: [
        { buffer: Buffer.from(PNG,), filename: "first.png", },
        { buffer: Buffer.from(PNG,), filename: "second.png", },
      ],
    },);

    expect(stored,).toEqual(["server-renamed.png", "server-renamed-2.png",],);
  });

  test("makes zero requests for an empty image list", async () => {
    const stub = stubUploadSequence([],);
    cleanup.push(stub.restore,);

    const stored = await uploadImagesToComfy("http://127.0.0.1:8188", {
      timeoutMs: 5_000,
      images: [],
    },);

    expect(stored,).toEqual([],);
    expect(stub.urls,).toEqual([],);
  });

  test("rejects at the first failing index and stops submitting the rest", async () => {
    const stub = stubUploadSequence([
      named("stored-a.png",),
      () => new Response("denied", { status: 500, },),
      named("never-reached.png",),
    ],);

    cleanup.push(stub.restore,);

    const run = uploadImagesToComfy("http://127.0.0.1:8188", {
      timeoutMs: 5_000,
      images: [
        { buffer: Buffer.from(PNG,), filename: "ref-a.png", },
        { buffer: Buffer.from(PNG,), filename: "ref-b.png", },
        { buffer: Buffer.from(PNG,), filename: "ref-c.png", },
      ],
    },);

    await expect(run,).rejects.toThrow("ComfyUI upload failed at index 1/3",);
    await expect(run.catch((error: unknown,) => (error as Error).message),).resolves
      .toContain("upload failed [500]",);

    expect(stub.urls,).toHaveLength(2,);
    expect(stub.forms.at(-1,)?.get("image",),).toBeInstanceOf(File,);
  });
});

describe("ComfyUIClient.uploadMask", () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => {
    for (const fn of cleanup.splice(0,)) { fn(); }
  },);

  test("posts the mask with its original_ref and returns the stored name", async () => {
    const { captured, restore, } = stubUpload(
      () => new Response(JSON.stringify({ name: "mask-1.png", },),),
    );

    cleanup.push(restore,);

    const name = await uploadMaskToComfy(
      "http://127.0.0.1:8188",
      5_000,
      Buffer.from(PNG,),
      "mask-1.png",
      { filename: "base.png", type: "input", },
    );

    expect(name,).toBe("mask-1.png",);
    expect(captured.url,).toBe("http://127.0.0.1:8188/upload/mask",);
    expect(captured.form?.get("original_ref",),).toBe(JSON.stringify({
      filename: "base.png",
      type: "input",
    },),);

    expect((captured.form?.get("image",) as File).name,).toBe("mask-1.png",);
  });

  test("throws with the HTTP status on failure", async () => {
    const { restore, } = stubUpload(() => new Response("denied", { status: 500, },));
    cleanup.push(restore,);
    await expect(client().uploadMask(Buffer.from(PNG,), "x.png", { filename: "base.png", },),).rejects
      .toThrow("mask upload failed [500]",);
  });
});
