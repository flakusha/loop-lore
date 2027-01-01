/**
 * Tests for the ComfyUI provider client (workflow submission, polling,
 * image download, node discovery).
 */
import { describe, expect, test, } from "bun:test";
import { Buffer, } from "node:buffer";
import { ComfyUIClient, } from "./comfyui";

type FetchHandler = (url: string, init: RequestInit,) => Response | Promise<Response>;

/**
 * @param handler
 * @param fn
 */
async function withMockFetch(handler: FetchHandler, fn: () => Promise<void>,): Promise<void> {
  const originalFetch = globalThis.fetch;

  (globalThis as Record<string, unknown>).fetch = handler;
  try {
    return await fn();
  } finally {
    (globalThis as Record<string, unknown>).fetch = originalFetch;
  }
}

/**
 * @param body
 * @param status
 */
function jsonResponse(body: unknown, status = 200,): Response {
  return Response.json(body, { status, },);
}

const workflow = {
  "3": { inputs: { seed: 1, }, class_type: "KSampler", _meta: { title: "Sampler", }, },
};

describe("ComfyUIClient", () => {
  describe("constructor", () => {
    test("strips trailing slashes from the base url", () => {
      const client = new ComfyUIClient({ baseUrl: "http://localhost:8188///", },);
      expect(client.baseUrl,).toBe("http://localhost:8188",);
    });

    test("applies default timeout and poll interval", () => {
      const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
      expect((client as unknown as { timeout: number }).timeout,).toBe(120_000,);
      expect((client as unknown as { pollIntervalMs: number }).pollIntervalMs,).toBe(500,);
    });

    test("throws for invalid urls", () => {
      expect(() => new ComfyUIClient({ baseUrl: "not-a-url", },)).toThrow(/Invalid ComfyUI URL/,);
      expect(() => new ComfyUIClient({ baseUrl: "https://remote-provider.example", },)).toThrow(/Invalid ComfyUI URL/,);
    });
  });

  describe("submitWorkflow", () => {
    test("posts the workflow and returns the prompt id", async () => {
      await withMockFetch(
        async (url, init,) => {
          expect(url,).toBe("http://localhost:8188/prompt",);
          expect(init.method,).toBe("POST",);
          expect(JSON.parse(init.body as string,),).toEqual({ prompt: workflow, },);
          return jsonResponse({ prompt_id: "abc-123", },);
        },
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188/", },);
          const result = await client.submitWorkflow(workflow,);
          expect(result.prompt_id,).toBe("abc-123",);
        },
      );
    });

    test("supports a base URL with a path prefix (llama-swap /comfyui proxy)", async () => {
      await withMockFetch(
        async (url,) => {
          expect(url,).toBe("http://localhost:8080/comfyui/prompt",);
          return jsonResponse({ prompt_id: "proxy-1", },);
        },
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8080/comfyui", },);
          const result = await client.submitWorkflow(workflow,);
          expect(result.prompt_id,).toBe("proxy-1",);
        },
      );
    });

    test("throws with the error body on non-ok responses", async () => {
      await withMockFetch(
        async () => jsonResponse({ error: "bad workflow", }, 500,),
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          try {
            await client.submitWorkflow(workflow,);
            expect.unreachable();
          } catch (error) {
            expect((error as Error).message,).toContain("[500]",);
            expect((error as Error).message,).toContain("bad workflow",);
          }
        },
      );
    });

    test("falls back to unknown when the error body cannot be read", async () => {
      await withMockFetch(
        async () =>
          ({
            ok: false,
            status: 400,
            text: async () => {
              throw new Error("body read failed",);
            },
          }) as unknown as Response,
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          try {
            await client.submitWorkflow(workflow,);
            expect.unreachable();
          } catch (error) {
            expect((error as Error).message,).toContain("unknown",);
          }
        },
      );
    });
  });

  describe("pollResult", () => {
    test("returns not done when the prompt has no history entry", async () => {
      await withMockFetch(
        async () => jsonResponse({},),
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          const result = await client.pollResult("missing-prompt",);
          expect(result.done,).toBe(false,);
        },
      );
    });

    test("returns images when completed", async () => {
      await withMockFetch(
        async () =>
          jsonResponse({
            "p1": {
              status: "completed",
              outputs: {
                "9": { images: [{ filename: "img1.png", subfolder: "sub", type: "output", },], },
                "10": { images: [{ filename: "img2.png", },], },
              },
            },
          },),
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          const result = await client.pollResult("p1",);
          expect(result.done,).toBe(true,);
          expect(result.images,).toEqual([
            { filename: "img1.png", subfolder: "sub", type: "output", },
            { filename: "img2.png", },
          ],);

          expect(result.error,).toBeUndefined();
        },
      );
    });

    test("returns empty images when completed without outputs", async () => {
      await withMockFetch(
        async () => jsonResponse({ "p1": { status: "completed", }, },),
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          const result = await client.pollResult("p1",);
          expect(result.done,).toBe(true,);
          expect(result.images,).toEqual([],);
        },
      );
    });

    test("reports the stored error for failed executions", async () => {
      await withMockFetch(
        async () => jsonResponse({ "p1": { status: "failed", error: "CUDA OOM", }, },),
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          const result = await client.pollResult("p1",);
          expect(result.done,).toBe(true,);
          expect(result.error,).toBe("CUDA OOM",);
        },
      );
    });

    test("reports a generic error for cancelled executions", async () => {
      await withMockFetch(
        async () => jsonResponse({ "p1": { status: "cancelled", }, },),
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          const result = await client.pollResult("p1",);
          expect(result.done,).toBe(true,);
          expect(result.error,).toBe("execution cancelled",);
        },
      );
    });

    test("returns not done while pending or running", async () => {
      await withMockFetch(
        async () => jsonResponse({ "p1": { status: "running", }, },),
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          const result = await client.pollResult("p1",);
          expect(result.done,).toBe(false,);
        },
      );
    });

    test("resolves the real /history object status shape", async () => {
      await withMockFetch(
        async () =>
          jsonResponse({
            "p1": {
              status: { status_str: "success", completed: true, messages: [], },
              outputs: {
                "9": { images: [{ filename: "img1.png", },], },
              },
            },
          },),
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          const result = await client.pollResult("p1",);
          expect(result.done,).toBe(true,);
          expect(result.images,).toEqual([{ filename: "img1.png", },],);
        },
      );
    });

    test("reports the real /history object error shape", async () => {
      await withMockFetch(
        async () =>
          jsonResponse({
            "p1": {
              status: { status_str: "error", completed: true, messages: [], },
            },
          },),
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          const result = await client.pollResult("p1",);
          expect(result.done,).toBe(true,);
          expect(result.error,).toBe("execution error",);
        },
      );
    });

    test("throws when the history fetch fails", async () => {
      await withMockFetch(
        async () => jsonResponse({}, 503,),
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          try {
            await client.pollResult("p1",);
            expect.unreachable();
          } catch (error) {
            expect((error as Error).message,).toContain("[503]",);
          }
        },
      );
    });
  });

  describe("waitForFiles", () => {
    test("returns audio and video files when completed", async () => {
      await withMockFetch(
        async () =>
          jsonResponse({
            p1: {
              status: "completed",
              outputs: {
                "9": { audio: [{ filename: "a.wav", subfolder: "sfx", type: "output", },], },
                "10": { gifs: [{ filename: "g.mp4", },], },
              },
            },
          },),
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          const files = await client.waitForFiles("p1",);
          expect(files,).toEqual([
            { kind: "audio", file: { filename: "a.wav", subfolder: "sfx", type: "output", }, },
            { kind: "video", file: { filename: "g.mp4", }, },
          ],);
        },
      );
    });
  });

  describe("waitForCompletion", () => {
    test("returns image filenames when the execution completes", async () => {
      await withMockFetch(
        async () =>
          jsonResponse({
            "p1": {
              status: "completed",
              outputs: { "9": { images: [{ filename: "a.png", }, { filename: "b.png", },], }, },
            },
          },),
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          const filenames = await client.waitForCompletion("p1", 1000,);
          expect(filenames,).toEqual(["a.png", "b.png",],);
        },
      );
    });

    test("throws when the execution failed", async () => {
      await withMockFetch(
        async () => jsonResponse({ "p1": { status: "failed", error: "boom", }, },),
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          try {
            await client.waitForCompletion("p1", 1000,);
            expect.unreachable();
          } catch (error) {
            expect((error as Error).message,).toContain("boom",);
          }
        },
      );
    });

    test("times out when the execution never completes", async () => {
      await withMockFetch(
        async () => jsonResponse({},),
        async () => {
          const client = new ComfyUIClient({
            baseUrl: "http://localhost:8188",
            pollIntervalMs: 10,
            timeout: 50,
          },);

          try {
            await client.waitForCompletion("p1",);
            expect.unreachable();
          } catch (error) {
            expect((error as Error).message,).toBe("ComfyUI execution timed out",);
          }
        },
      );
    });
  });

  describe("cancelExecution", () => {
    test("posts to the interrupt endpoint", async () => {
      let capturedUrl: string | undefined;
      let capturedMethod: string | undefined;
      await withMockFetch(
        async (url, init,) => {
          capturedUrl = url;
          capturedMethod = init.method;
          return jsonResponse({},);
        },
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          await client.cancelExecution("p1",);
        },
      );

      expect(capturedUrl,).toBe("http://localhost:8188/interrupt",);
      expect(capturedMethod,).toBe("POST",);
    });

    test("targets a specific prompt via a JSON { prompt_id } body", async () => {
      let capturedBody: string | undefined;
      let capturedContentType: string | undefined;
      await withMockFetch(
        async (_url, init,) => {
          capturedBody = typeof init.body === "string" ? init.body : undefined;
          capturedContentType = new Headers(init.headers,).get("Content-Type",) ?? undefined;
          return jsonResponse({},);
        },
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          await client.cancelExecution("p1",);
        },
      );

      expect(capturedBody,).toBe('{"prompt_id":"p1"}',);
      expect(capturedContentType,).toBe("application/json",);
    });

    test("omits the body when no prompt id is given (box-global interrupt)", async () => {
      let capturedBody: string | undefined;
      await withMockFetch(
        async (_url, init,) => {
          capturedBody = typeof init.body === "string" ? init.body : undefined;
          return jsonResponse({},);
        },
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          await client.cancelExecution();
        },
      );

      expect(capturedBody,).toBeUndefined();
    });
  });

  describe("getNodeInfo", () => {
    test("returns the object_info payload", async () => {
      let authorization: string | null | undefined;
      await withMockFetch(
        async (_url: string, init?: RequestInit,) => {
          authorization = new Headers(init?.headers,).get("authorization",);
          return jsonResponse({
            KSampler: {
              name: "KSampler",
              display_name: "KSampler",
              category: "sampling",
              input: {},
              output: [],
              output_name: [],
            },
          },);
        },
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          const info = await client.getNodeInfo();
          expect(info.KSampler?.display_name,).toBe("KSampler",);
          // No api key configured: no authorization header is sent.
          expect(authorization,).toBeNull();
        },
      );
    });

    test("sends the bearer header when an api key is configured", async () => {
      let authorization: string | null | undefined;
      await withMockFetch(
        async (_url: string, init?: RequestInit,) => {
          authorization = new Headers(init?.headers,).get("authorization",);
          return jsonResponse({},);
        },
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", apiKey: "secret", },);
          await client.getNodeInfo();
        },
      );

      expect(authorization,).toBe("Bearer secret",);
    });

    test("throws when object_info fails", async () => {
      await withMockFetch(
        async () => jsonResponse({}, 404,),
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          try {
            await client.getNodeInfo();
            expect.unreachable();
          } catch (error) {
            expect((error as Error).message,).toContain("[404]",);
          }
        },
      );
    });
  });

  describe("downloadImage", () => {
    test("builds the view url with params and returns a buffer", async () => {
      let capturedUrl: string | undefined;
      await withMockFetch(
        async (url,) => {
          capturedUrl = url;
          return new Response(new Uint8Array([1, 2, 3,],), { status: 200, },);
        },
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          const buffer = await client.downloadImage("img.png", "sub", "temp",);
          expect(buffer,).toBeInstanceOf(Buffer,);
          expect(buffer.length,).toBe(3,);
        },
      );

      expect(capturedUrl,).toContain("/view?",);
      expect(capturedUrl,).toContain("filename=img.png",);
      expect(capturedUrl,).toContain("type=temp",);
      expect(capturedUrl,).toContain("subfolder=sub",);
    });

    test("omits subfolder when absent", async () => {
      let capturedUrl: string | undefined;
      await withMockFetch(
        async (url,) => {
          capturedUrl = url;
          return new Response(new Uint8Array([1,],), { status: 200, },);
        },
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          await client.downloadImage("img.png", undefined, "output",);
        },
      );

      expect(capturedUrl,).not.toContain("subfolder",);
    });

    test("throws when the download fails", async () => {
      await withMockFetch(
        async () => jsonResponse({}, 500,),
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          try {
            await client.downloadImage("img.png",);
            expect.unreachable();
          } catch (error) {
            expect((error as Error).message,).toContain("img.png",);
          }
        },
      );
    });
  });

  describe("runWorkflow", () => {
    test("submits, waits, and downloads all images", async () => {
      const calls: string[] = [];
      await withMockFetch(
        async (url,) => {
          calls.push(url,);
          if (url.endsWith("/prompt",)) {
            return jsonResponse({ prompt_id: "p1", },);
          }

          if (url.includes("/history/",)) {
            return jsonResponse({
              p1: {
                status: "completed",
                outputs: { "9": { images: [{ filename: "a.png", }, { filename: "b.png", },], }, },
              },
            },);
          }

          return new Response(new Uint8Array([7, 8,],), { status: 200, },);
        },
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          const buffers = await client.runWorkflow(workflow,);
          expect(buffers,).toHaveLength(2,);
          expect(buffers[0]?.length,).toBe(2,);
        },
      );

      expect(calls.filter((u,) => u.includes("/view?",)),).toHaveLength(2,);
    });
  });

  describe("runWorkflowFiles", () => {
    test("tags audio outputs and downloads each file", async () => {
      const calls: string[] = [];
      await withMockFetch(
        async (url,) => {
          calls.push(url,);
          if (url.endsWith("/prompt",)) {
            return jsonResponse({ prompt_id: "p1", },);
          }

          if (url.includes("/history/",)) {
            return jsonResponse({
              p1: {
                status: "completed",
                outputs: { "9": { audio: [{ filename: "track.wav", },], }, },
              },
            },);
          }

          return new Response(new Uint8Array([1, 2, 3,],), { status: 200, },);
        },
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          const files = await client.runWorkflowFiles(workflow,);
          expect(files,).toHaveLength(1,);
          expect(files[0]?.kind,).toBe("audio",);
          expect(files[0]?.buffer.length,).toBe(3,);
        },
      );

      expect(calls.filter((u,) => u.includes("/view?",)),).toHaveLength(1,);
    });
  });

  describe("model folders", () => {
    test("lists model folders and folder contents with auth headers", async () => {
      const calls: Array<{ url: string; auth?: string | null }> = [];
      await withMockFetch(
        async (url, init,) => {
          calls.push({
            url,
            auth: new Headers(init.headers,).get("authorization",),
          },);

          if (url.endsWith("/models",)) {
            return jsonResponse(["clip", "diffusion_models",],);
          }

          return jsonResponse(["clip-a.safetensors",],);
        },
        async () => {
          const client = new ComfyUIClient({
            baseUrl: "http://localhost:8188",
            apiKey: "secret",
          },);

          expect(await client.listModelFolders(),).toEqual(["clip", "diffusion_models",],);
          expect(await client.listModelFolder("diffusion_models",),).toEqual(["clip-a.safetensors",],);
        },
      );

      expect(calls[0]?.url,).toBe("http://localhost:8188/models",);
      expect(calls[1]?.url,).toBe("http://localhost:8188/models/diffusion_models",);
      expect(calls.every((call,) => call.auth === "Bearer secret"),).toBe(true,);
    });

    test("throws for non-OK folder responses", async () => {
      await withMockFetch(
        async () => jsonResponse({ error: "missing", }, 404,),
        async () => {
          const client = new ComfyUIClient({ baseUrl: "http://localhost:8188", },);
          expect(client.listModelFolder("vae",),).rejects.toThrow(/failed \[404\]/,);
        },
      );
    });
  });
});
