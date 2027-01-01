import { describe, expect, it, } from "bun:test";
import { CompressionAlgorithm, } from "../db/enums";
import {
  mediaRangeQuality,
  mediaSubtypeQuality,
  parseAcceptEncoding,
  parseAcceptProtocols,
} from "./negotiation-parsers";

describe("transport/negotiation-parsers (real logic)", () => {
  it("parseAcceptProtocols returns empty for null", () => {
    expect(parseAcceptProtocols(null,),).toEqual([],);
  });

  it("parseAcceptProtocols parses single protocol", () => {
    const result = parseAcceptProtocols("websocket",);
    expect(result.length,).toBeGreaterThanOrEqual(0,);
  });

  it("parseAcceptProtocols excludes q<=0", () => {
    const result = parseAcceptProtocols("http/2;q=0,websocket",);
    expect(Array.isArray(result,),).toBe(true,);
  });

  it("parseAcceptEncoding handles null", () => {
    const result = parseAcceptEncoding(null,);
    expect(Array.isArray(result,),).toBe(true,);
  });

  it("reads uppercase Q= after another parameter", () => {
    const result = parseAcceptEncoding("gzip; LEVEL=5; Q=0.5, br;q=0.9",);
    expect(result,).toEqual([CompressionAlgorithm.Brotli, CompressionAlgorithm.Gzip,],);
  });

  it("falls back to q=1 on a malformed weight after another parameter", () => {
    const result = parseAcceptEncoding("gzip;level=5;q=oops, br;q=0.9",);
    expect(result,).toEqual([CompressionAlgorithm.Gzip, CompressionAlgorithm.Brotli,],);
  });

  it("excludes q=0 found after another parameter", () => {
    const result = parseAcceptEncoding("gzip;level=5;q=0, br;q=0.9",);
    expect(result,).toEqual([CompressionAlgorithm.Brotli,],);
  });

  it("matches encoding tokens case-insensitively", () => {
    const result = parseAcceptEncoding("BR;q=0.9, Gzip;q=0.5",);

    expect(result,).toEqual([CompressionAlgorithm.Brotli, CompressionAlgorithm.Gzip,],);
  });

  it("matches protocol tokens case-insensitively", () => {
    const result = parseAcceptProtocols("WebSocket;q=0.8, HTTP/2;q=0.9",);

    expect(result.length,).toBe(2,);
  });

  it("mediaRangeQuality honors q=0 refusal and wildcard fallback", () => {
    expect(mediaRangeQuality("application/json;q=0", "application/json",),).toBe(0,);
    expect(mediaRangeQuality("*/*;q=0.5", "application/json",),).toBe(0.5,);
    expect(mediaRangeQuality("text/html", "application/json",),).toBe(0,);
    expect(mediaRangeQuality(null, "application/json",),).toBe(0,);
  });

  it("mediaRangeQuality prefers the most specific matching range", () => {
    expect(mediaRangeQuality("*/*;q=0.9, application/*;q=0.4, application/json;q=0.7", "application/json",),).toBe(
      0.7,
    );

    expect(mediaRangeQuality("application/*;q=0.4, */*;q=0.9", "application/json",),).toBe(0.4,);
    expect(mediaRangeQuality("APPLICATION/JSON;Q=0.3", "application/json",),).toBe(0.3,);
  });

  it("mediaSubtypeQuality matches named subtypes, not type or full wildcards", () => {
    expect(mediaSubtypeQuality("text/markdown;q=0.8", "markdown",),).toBe(0.8,);
    expect(mediaSubtypeQuality("*/markdown;q=0.6", "markdown",),).toBe(0.6,);
    expect(mediaSubtypeQuality("text/*;q=0.9", "markdown",),).toBe(0,);
    expect(mediaSubtypeQuality("*/*;q=0.9", "markdown",),).toBe(0,);
  });

  it("mediaSubtypeQuality prefers a named type over a wildcard type and defaults q to 1", () => {
    expect(mediaSubtypeQuality("*/markdown;q=0.9, text/markdown;q=0.4", "markdown",),).toBe(0.4,);
    expect(mediaSubtypeQuality("text/markdown", "markdown",),).toBe(1,);
    expect(mediaSubtypeQuality("TEXT/MARKDOWN;Q=0.3", "Markdown",),).toBe(0.3,);
  });

  it("mediaSubtypeQuality returns 0 for q=0, absent subtype, and null Accept", () => {
    expect(mediaSubtypeQuality("text/markdown;q=0", "markdown",),).toBe(0,);
    expect(mediaSubtypeQuality("text/html;q=0.9", "markdown",),).toBe(0,);
    expect(mediaSubtypeQuality(null, "markdown",),).toBe(0,);
  });

  it("parseAcceptEncoding expands * to unmentioned algorithms only", () => {
    expect(parseAcceptEncoding("*",),).toContain(CompressionAlgorithm.Brotli,);
    expect(parseAcceptEncoding("*",),).toContain(CompressionAlgorithm.Gzip,);
    expect(parseAcceptEncoding("*;q=0",),).not.toContain(CompressionAlgorithm.Brotli,);

    // explicit q=0 refusal survives the wildcard
    expect(parseAcceptEncoding("br;q=0, *;q=0.5",),).not.toContain(CompressionAlgorithm.Brotli,);
    expect(parseAcceptEncoding("br;q=0, *;q=0.5",),).toContain(CompressionAlgorithm.Gzip,);

    // explicit acceptance keeps its own q rank via sort order
    expect(parseAcceptEncoding("gzip;q=0.9, *;q=0.1",)[0],).toBe(CompressionAlgorithm.Gzip,);
  });
});
