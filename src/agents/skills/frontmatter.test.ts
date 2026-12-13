// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** parseFrontmatter: scalars, nesting, lists, folded/literal blocks, malformed input. */
import { describe, expect, test, } from "bun:test";
import { parseFrontmatter, } from "./frontmatter";

describe("parseFrontmatter", () => {
  test("returns empty metadata and the whole text as body without frontmatter", () => {
    const parsed = parseFrontmatter("# Title\n\nbody\n",);
    expect(parsed.fields,).toEqual({},);
    expect(parsed.lists,).toEqual({},);
    expect(parsed.head,).toBe("",);
    expect(parsed.body,).toBe("# Title\n\nbody\n",);
  });

  test("returns empty metadata when the closing delimiter is missing", () => {
    const parsed = parseFrontmatter("---\nname: x\nnever closed\n",);
    expect(parsed.fields,).toEqual({},);
    expect(parsed.body,).toBe("---\nname: x\nnever closed\n",);
  });

  test("parses scalars with quote stripping and keeps head + body verbatim", () => {
    const source = `---\nname: my-skill\ndescription: "quoted value"\ntag: 'single'\nempty:\n---\n# Body\n`;
    const parsed = parseFrontmatter(source,);
    expect(parsed.fields.name,).toBe("my-skill",);
    expect(parsed.fields.description,).toBe("quoted value",);
    expect(parsed.fields.tag,).toBe("single",);
    expect("empty" in parsed.fields,).toBe(false,);
    expect(parsed.body,).toBe("# Body\n",);
    expect(parsed.head + parsed.body,).toBe(source,);
  });

  test("leaves mismatched quotes untouched", () => {
    const parsed = parseFrontmatter(`---\na: "open\nb: 'x"\nc: "\n---\nbody\n`,);
    expect(parsed.fields.a,).toBe(`"open`,);
    expect(parsed.fields.b,).toBe(`'x"`,);
    expect(parsed.fields.c,).toBe(`"`,);
  });

  test("flattens nested metadata into dotted keys", () => {
    const parsed = parseFrontmatter(
      `---\nmetadata:\n  agents:\n    routes: [/api/x]\n  owner: team-a\nname: top\n---\nbody\n`,
    );

    expect(parsed.lists["metadata.agents.routes"],).toEqual(["/api/x",],);
    expect(parsed.fields["metadata.owner"],).toBe("team-a",);
    expect(parsed.fields.name,).toBe("top",);
  });

  test("parses inline lists, dropping empties and unquoting items", () => {
    const parsed = parseFrontmatter(`---\nskills: [alpha, "beta", , gamma]\nnone: []\ncount: 3\n---\nbody\n`,);
    expect(parsed.lists.skills,).toEqual(["alpha", "beta", "gamma",],);
    expect(parsed.lists.none,).toEqual([],);
    expect(parsed.fields.count,).toBe("3",);
  });

  test("parses block lists under a key and ignores a root-level dash line", () => {
    const parsed = parseFrontmatter(
      `---\n- orphan\ntools:\n  - shell\n  - "read file"\nname: x\n---\nbody\n`,
    );

    expect(parsed.lists.tools,).toEqual(["shell", "read file",],);
    expect(parsed.fields.name,).toBe("x",);
  });

  test("folds > block scalars with spaces and keeps literal blocks with newlines", () => {
    const parsed = parseFrontmatter(
      `---\nfolded: >\n  line one\n  line two\n\nliteral: |\n  first\n  second\nnext: after\n---\nbody\n`,
    );

    expect(parsed.fields.folded,).toBe("line one line two",);
    expect(parsed.fields.literal,).toBe("first\nsecond",);
    expect(parsed.fields.next,).toBe("after",);
  });

  test("does not truncate at a --- line inside block-scalar content", () => {
    const source = `---\ndescription: |\n  first line\n---\nname: kept\n---\n# Body\n`;
    const parsed = parseFrontmatter(source,);
    expect(parsed.fields.description,).toBe("first line",);
    expect(parsed.fields.name,).toBe("kept",);
    expect(parsed.body,).toBe("# Body\n",);
    expect(parsed.head + parsed.body,).toBe(source,);
  });

  test("skips blank lines, comments and non-key lines", () => {
    const parsed = parseFrontmatter(
      `---\n# comment\n\nname: x\nthis is not a key line\nalso: ok\n---\nbody\n`,
    );

    expect(parsed.fields,).toEqual({ name: "x", also: "ok", },);
  });

  test("normalises CRLF input before parsing", () => {
    const parsed = parseFrontmatter("---\r\nname: crlf\r\n---\r\nbody\r\n",);
    expect(parsed.fields.name,).toBe("crlf",);
    expect(parsed.body,).toBe("body\n",);
  });

  test("closes on a line-anchored delimiter, not on a --- inside a quoted value", () => {
    const text = '---\nname: demo\ndescription: "first line\n--- not a delimiter\nthird line"\n---\n\n# body\n';
    const parsed = parseFrontmatter(text,);
    expect(parsed.fields.name,).toBe("demo",);
    expect(parsed.body,).toBe("\n# body\n",);
  });

  test("closes on a CRLF document", () => {
    const parsed = parseFrontmatter("---\r\nname: demo\r\ndescription: desc\r\n---\r\n\r\n# body\r\n",);
    expect(parsed.fields.name,).toBe("demo",);
    expect(parsed.fields.description,).toBe("desc",);
    expect(parsed.body,).toBe("\n# body\n",);
  });
});
