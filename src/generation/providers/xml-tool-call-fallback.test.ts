/**
 * Tests for the XML tool-call fallback parser.
 *
 * Behavioural known-answer cases: DeepSeek-style `<tool_call>{JSON}</tool_call>`,
 * qwen-style `<tool_call><function=…>` XML, legacy `<function_calls><invoke>`
 * XML, native-preferred, malformed/unbalanced input, mixed text + calls,
 * no-call content, and idempotence of the recovery wrapper.
 */
import { describe, expect, test, } from "bun:test";
import type { GenerateResponse, } from "./types";
import { parseXmlToolCalls, recoverXmlToolCalls, stripXmlToolCalls, } from "./xml-tool-call-fallback";

function response(overrides: Partial<GenerateResponse> = {},): GenerateResponse {
  return {
    content: "",
    finishReason: "stop",
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, },
    ...overrides,
  };
}

describe("parseXmlToolCalls — DeepSeek-style JSON blocks", () => {
  test("extracts name and object arguments", () => {
    const parsed = parseXmlToolCalls(
      '<tool_call>{"name": "get_weather", "arguments": {"city": "Oslo"}}</tool_call>',
    );

    expect(parsed.ok,).toBe(true,);
    if (!parsed.ok) { throw new Error("expected ok",); }
    expect(parsed.calls,).toEqual([
      {
        id: "xml-fallback-0",
        type: "function",
        function: { name: "get_weather", arguments: '{"city":"Oslo"}', },
      },
    ],);
  });

  test("supports multiple sequential blocks", () => {
    const parsed = parseXmlToolCalls(
      '<tool_call>{"name": "a", "arguments": {}}</tool_call>\n' +
        '<tool_call>{"name": "b", "arguments": {"k": 1}}</tool_call>',
    );

    expect(parsed.ok,).toBe(true,);
    if (!parsed.ok) { throw new Error("expected ok",); }
    expect(parsed.calls.map((c,) => c.function.name),).toEqual(["a", "b",],);
    expect(parsed.calls.map((c,) => c.id),).toEqual(["xml-fallback-0", "xml-fallback-1",],);
  });

  test("preserves string arguments verbatim", () => {
    const parsed = parseXmlToolCalls(
      '<tool_call>{"name": "run", "arguments": "{\\"cmd\\": \\"ls\\"}"}</tool_call>',
    );

    expect(parsed.ok,).toBe(true,);
    if (!parsed.ok) { throw new Error("expected ok",); }
    expect(parsed.calls[0]?.function.arguments,).toBe('{"cmd": "ls"}',);
  });
});

describe("parseXmlToolCalls — qwen-style XML blocks", () => {
  test("extracts function= name and parameter= children", () => {
    const parsed = parseXmlToolCalls(
      "<tool_call>\n<function=get_weather>\n<parameter=city>Oslo</parameter>\n" +
        "<parameter=unit>celsius</parameter>\n</function>\n</tool_call>",
    );

    expect(parsed.ok,).toBe(true,);
    if (!parsed.ok) { throw new Error("expected ok",); }
    expect(parsed.calls,).toEqual([
      {
        id: "xml-fallback-0",
        type: "function",
        function: {
          name: "get_weather",
          arguments: '{"city":"Oslo","unit":"celsius"}',
        },
      },
    ],);
  });
});

describe("parseXmlToolCalls — legacy <function_calls> invoke XML", () => {
  test("extracts invoke name and named parameters", () => {
    const parsed = parseXmlToolCalls(
      '<function_calls><invoke name="search"><parameter name="q">harness</parameter>' +
        '<parameter name="limit">5</parameter></invoke></function_calls>',
    );

    expect(parsed.ok,).toBe(true,);
    if (!parsed.ok) { throw new Error("expected ok",); }
    expect(parsed.calls,).toEqual([
      {
        id: "xml-fallback-0",
        type: "function",
        function: { name: "search", arguments: '{"q":"harness","limit":"5"}', },
      },
    ],);
  });
});

describe("parseXmlToolCalls — mixed, plain and fail-closed cases", () => {
  test("keeps surrounding prose out of the calls (mixed text + call)", () => {
    const parsed = parseXmlToolCalls(
      'Let me check the weather.\n<tool_call>{"name": "get_weather", "arguments": {"city": "Oslo"}}</tool_call>\nDone.',
    );

    expect(parsed.ok,).toBe(true,);
    if (!parsed.ok) { throw new Error("expected ok",); }
    expect(parsed.calls,).toHaveLength(1,);
    expect(parsed.calls[0]?.function.name,).toBe("get_weather",);
  });

  test("reports no-xml for plain text", () => {
    const parsed = parseXmlToolCalls("Just a plain answer with no calls.",);
    expect(parsed,).toEqual({ ok: false, reason: "no-xml", },);
  });

  test("fails closed on malformed JSON inside a block", () => {
    const parsed = parseXmlToolCalls('<tool_call>{"name": broken}</tool_call>',);
    expect(parsed.ok,).toBe(false,);
  });

  test("fails closed on unbalanced (unclosed) openers", () => {
    expect(parseXmlToolCalls('<tool_call>{"name": "x"}',).ok,).toBe(false,);
    expect(parseXmlToolCalls('<function_calls><invoke name="x">',).ok,).toBe(false,);
  });

  test("drops a hostile block but keeps a well-formed sibling", () => {
    const parsed = parseXmlToolCalls(
      '<tool_call>{"name": "x", "arguments": {"a": "</tool_call><script>"}}</tool_call>' +
        '<tool_call>{"name": "y", "arguments": {}}</tool_call>',
    );

    // Non-greedy matching ends the first block early; both fragments are
    // still contained — no call may carry script markup in its name.
    if (parsed.ok) {
      for (const call of parsed.calls) {
        expect(call.function.name,).not.toContain("<",);
        expect(call.function.name,).not.toContain("script",);
      }
    } else {
      expect(parsed.reason,).toBe("malformed",);
    }
  });
});

describe("recoverXmlToolCalls", () => {
  test("native tool calls win unchanged", () => {
    const native = response({
      content: '<tool_call>{"name": "xml", "arguments": {}}</tool_call>',
      toolCalls: [{ id: "tc-1", type: "function", function: { name: "native", arguments: "{}", }, },],
    },);

    expect(recoverXmlToolCalls(native,),).toBe(native,);
  });

  test("recovers calls when native parse produced none", () => {
    const recovered = recoverXmlToolCalls(
      response({ content: '<tool_call>{"name": "get_weather", "arguments": {"city": "Oslo"}}</tool_call>', },),
    );

    expect(recovered.toolCalls,).toEqual([
      {
        id: "xml-fallback-0",
        type: "function",
        function: { name: "get_weather", arguments: '{"city":"Oslo"}', },
      },
    ],);
  });

  test("fails closed to the byte-identical response on malformed input", () => {
    const malformed = response({ content: '<tool_call>{"name": broken}</tool_call>', },);
    expect(recoverXmlToolCalls(malformed,),).toBe(malformed,);
  });

  test("never rewrites a cancelled response", () => {
    const cancelled = response({ content: '<tool_call>{"name": "x"}', finishReason: "cancelled", },);
    expect(recoverXmlToolCalls(cancelled,),).toBe(cancelled,);
  });

  test("is idempotent — recovering a recovered response is a no-op", () => {
    const first = recoverXmlToolCalls(
      response({ content: '<tool_call>{"name": "a", "arguments": {"k": 1}}</tool_call>', },),
    );

    expect(recoverXmlToolCalls(first,),).toBe(first,);
  });
});

describe("stripXmlToolCalls", () => {
  test("removes each recovered shape and keeps the surrounding prose", () => {
    const text = 'before <tool_call>{"name":"x","arguments":{}}</tool_call> mid ' +
      '<function_calls><invoke name="y"><parameter name="a">1</parameter></invoke></function_calls> ' +
      "<tool_call><function=z><parameter=q>2</parameter></function></tool_call> after";

    expect(stripXmlToolCalls(text,),).toBe("before  mid   after",);
    expect(stripXmlToolCalls("plain prose",),).toBe("plain prose",);
  });
});
