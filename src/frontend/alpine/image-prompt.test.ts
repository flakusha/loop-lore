import { describe, expect, test, } from "bun:test";
import { capImagePrompt, imagePrompt, MAX_IMAGE_PROMPT, } from "./image-prompt";

interface PromptMsg {
  id: string;
  role: string;
  content?: string;
  actor_name?: string;
}

interface PromptCtx {
  messages: PromptMsg[];
  currentCharacter: { id: string; description?: string } | null;
  userDisplayName: string;
  toasts: { type: string; message: string }[];
  sent: { msgId: string; prompt?: string }[];
}

function buildCtx(overrides: Partial<PromptCtx> = {},) {
  const toasts: { type: string; message: string }[] = [];
  const sent: { msgId: string; prompt?: string }[] = [];
  return {
    ...imagePrompt,
    messages: [] as PromptMsg[],
    currentCharacter: null,
    userDisplayName: "You",
    toasts,
    sent,
    $dispatch: (event: string, detail: unknown,) => {
      if (event === "show-toast") { toasts.push(detail as { type: string; message: string },); }
    },
    generateImageFromMessage: async (msgId: string, prompt?: string,) => {
      sent.push({ msgId, prompt, },);
    },
    ...overrides,
  };
}

describe("imagePrompt", () => {
  test("open prefills the full message text capped at the backend limit", () => {
    const ctx = buildCtx({
      messages: [{ id: "m1", role: "user", content: "a".repeat(MAX_IMAGE_PROMPT + 50,), },],
    },);

    ctx.openImagePrompt("m1",);
    expect(ctx._imagePromptOpen,).toBe(true,);
    expect(ctx._imagePromptMessageId,).toBe("m1",);
    expect(ctx._imagePromptText,).toHaveLength(MAX_IMAGE_PROMPT,);
  });

  test("message preset restores the current message and custom clears", () => {
    const ctx = buildCtx({ messages: [{ id: "m1", role: "user", content: "original", },], },);
    ctx.openImagePrompt("m1",);
    ctx._imagePromptText = "edited";
    ctx.applyImagePromptPreset("message",);
    expect(ctx._imagePromptText,).toBe("original",);
    ctx.applyImagePromptPreset("custom",);
    expect(ctx._imagePromptText,).toBe("",);
  });

  test("last preset includes speaker and content for the last N messages", () => {
    const ctx = buildCtx({
      messages: [
        { id: "m1", role: "user", content: "one", actor_name: "Ada", },
        { id: "m2", role: "assistant", content: "two", actor_name: "GM", },
        { id: "m3", role: "assistant", content: "three", actor_name: "GM", },
        { id: "m4", role: "assistant", content: "four", actor_name: "GM", },
      ],
    },);

    ctx._imagePromptMessageId = "m3";
    ctx._imagePromptLastN = 3;
    ctx.applyImagePromptPreset("last",);
    expect(ctx._imagePromptText,).toBe("Ada: one\n\nGM: two\n\nGM: three",);
  });

  test("last preset falls back to the user display name for user messages", () => {
    const ctx = buildCtx({ messages: [{ id: "m1", role: "user", content: "hello", },], },);
    ctx._imagePromptMessageId = "m1";
    ctx.applyImagePromptPreset("last",);
    expect(ctx._imagePromptText,).toBe("You: hello",);
  });

  test("character preset uses the current character description", () => {
    const ctx = buildCtx({ currentCharacter: { id: "c1", description: "A wary elf.", }, },);
    ctx.applyImagePromptPreset("character",);
    expect(ctx._imagePromptText,).toBe("A wary elf.",);
  });

  test("character preset warns and keeps the text when there is no description", () => {
    const ctx = buildCtx();
    ctx._imagePromptText = "keep";
    ctx.applyImagePromptPreset("character",);
    expect(ctx._imagePromptText,).toBe("keep",);
    expect(ctx.toasts[0]!.type,).toBe("warning",);
  });

  test("submit sends the trimmed prompt and leaves closing to the send path", async () => {
    const ctx = buildCtx({ messages: [{ id: "m1", role: "user", content: "", },], },);
    ctx.openImagePrompt("m1",);
    ctx._imagePromptText = "  paint a castle  ";
    await ctx.submitImagePrompt();
    expect(ctx.sent,).toEqual([{ msgId: "m1", prompt: "paint a castle", },],);
    expect(ctx._imagePromptOpen,).toBe(true,);
  });

  test("submit warns and sends nothing for a blank prompt", async () => {
    const ctx = buildCtx({ messages: [{ id: "m1", role: "user", content: "", },], },);
    ctx.openImagePrompt("m1",);
    ctx._imagePromptText = "   ";
    await ctx.submitImagePrompt();
    expect(ctx.sent,).toEqual([],);
    expect(ctx.toasts[0]!.type,).toBe("warning",);
    expect(ctx._imagePromptOpen,).toBe(true,);
  });

  test("closing the editor sends nothing and resets state", () => {
    const ctx = buildCtx({ messages: [{ id: "m1", role: "user", content: "hi", },], },);
    ctx.openImagePrompt("m1",);
    ctx.closeImagePrompt();
    expect(ctx.sent,).toEqual([],);
    expect(ctx._imagePromptOpen,).toBe(false,);
    expect(ctx._imagePromptText,).toBe("",);
  });

  test("capImagePrompt truncates to the backend limit", () => {
    expect(capImagePrompt("short",),).toBe("short",);
    expect(capImagePrompt("a".repeat(MAX_IMAGE_PROMPT + 50,),),).toHaveLength(MAX_IMAGE_PROMPT,);
  });
});
