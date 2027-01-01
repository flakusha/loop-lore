// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  applyIntakeReview,
  fileHandlesToFiles,
  handleLaunchFiles,
  initFileHandlerIntake,
  initPwaIntake,
  parseShareIntake,
  reviewFor,
  showIntakeReview,
} from "./intake";
import type { FileHandleLike, IntakeModalDeps, } from "./intake";

type FakeCard = {
  tagName: string;
  className: string;
  textContent: string;
  attrs: Record<string, string>;
  children: FakeCard[];
  setAttribute: (name: string, value: string,) => void;
  append: (...nodes: FakeCard[]) => void;
  remove: () => void;
};

/** Minimal fake import modal for the review/prefill behavior tests. */
function createFakeModal() {
  const bodyChildren: FakeCard[] = [];
  const fileInput = { value: "", };
  const urlInput = { value: "", };
  const doc = {
    createElement(tag: string,): FakeCard {
      const card: FakeCard = {
        tagName: tag,
        className: "",
        textContent: "",
        attrs: {},
        children: [],
        setAttribute(name: string, value: string,) {
          card.attrs[name] = value;
        },
        append(...nodes: FakeCard[]) {
          card.children.push(...nodes,);
        },
        remove() {
          delete card.attrs.removed;
        },
      };

      return card;
    },
  };

  const body = {
    get firstChild() {
      return bodyChildren[0] ?? null;
    },
    insertBefore(node: FakeCard, ref: FakeCard | null,) {
      const index = ref ? bodyChildren.indexOf(ref,) : -1;
      if (index >= 0) { bodyChildren.splice(index, 0, node,); }
      else { bodyChildren.unshift(node,); }

      return node;
    },
  };

  const modal = {
    ownerDocument: doc,
    querySelector(selector: string,) {
      if (selector === ".modal-body") { return body; }
      if (selector === '[data-testid="pwa-intake-review"]') {
        return bodyChildren.find((node,) => node.attrs["data-testid"] === "pwa-intake-review") ?? null;
      }

      if (selector === "#import-file-input") { return fileInput; }
      if (selector === 'input[name="url"]') { return urlInput; }
      return null;
    },
  };

  return { modal, doc, bodyChildren, fileInput, urlInput, };
}

/** @returns the text content of the review card rows. */
function reviewText(bodyChildren: FakeCard[],): string[] {
  const card = bodyChildren.find((node,) => node.attrs["data-testid"] === "pwa-intake-review");
  return (card?.children ?? []).map((child,) => child.textContent);
}

function makeFile(name: string,): File {
  return new File(["content",], name, { type: "application/json", },);
}

describe("parseShareIntake", () => {
  test("returns the shared URL and title when the PWA share marker is present", () => {
    expect(parseShareIntake("?pwa=share&url=https%3A%2F%2Fexample.com%2Fcard.png&title=Card",),).toEqual({
      kind: "url",
      url: "https://example.com/card.png",
      title: "Card",
    },);
  });

  test("extracts the first http URL from shared text when url is empty", () => {
    expect(
      parseShareIntake("?pwa=share&text=look%20at%20https%3A%2F%2Fexample.com%2Fa.json%20now",),
    ).toEqual({ kind: "url", url: "https://example.com/a.json", },);
  });

  test("ignores non-share URLs and non-http shared content", () => {
    expect(parseShareIntake("?foo=bar&url=https%3A%2F%2Fexample.com",),).toBeNull();
    expect(parseShareIntake("?pwa=share&url=javascript%3Aalert(1)",),).toBeNull();
    expect(parseShareIntake("?pwa=share&text=just%20text",),).toBeNull();
  });
});

describe("fileHandlesToFiles", () => {
  test("resolves valid handles and skips rejected ones", async () => {
    const handles: FileHandleLike[] = [
      { getFile: async () => makeFile("card.json",), },
      {
        getFile: async () => {
          throw new Error("gone",);
        },
      },
      { getFile: async () => makeFile("portrait.png",), },
    ];

    const files = await fileHandlesToFiles(handles,);
    expect(files.map((entry,) => entry.name),).toEqual(["card.json", "portrait.png",],);
  });
});

describe("reviewFor", () => {
  test("describes a shared URL and states nothing imports yet", () => {
    const review = reviewFor({ kind: "url", url: "https://example.com/card.png", },);
    expect(review.heading,).toBe("Import shared link?",);
    expect(review.rows,).toContain("URL: https://example.com/card.png",);
    expect(review.rows,).toContain("Nothing is imported until you confirm.",);
  });

  test("describes one file vs multiple files", () => {
    const one = makeFile("card.json",);
    const two = makeFile("portrait.png",);
    expect(reviewFor({ kind: "files", files: [{ name: one.name, file: one, },], },).heading,).toBe(
      "Import this file?",
    );

    const multi = reviewFor({
      kind: "files",
      files: [{ name: one.name, file: one, }, { name: two.name, file: two, },],
    },);

    expect(multi.heading,).toBe("Import these files?",);
    expect(multi.rows,).toContain("File: portrait.png",);
  });
});

describe("applyIntakeReview", () => {
  test("prefills files into the existing input without submitting", () => {
    const { modal, bodyChildren, } = createFakeModal();
    const assigned: File[] = [];
    const file = makeFile("card.json",);
    const card = applyIntakeReview(
      modal as unknown as Element,
      { kind: "files", files: [{ name: file.name, file, },], },
      { assignFiles: (_input, files,) => assigned.push(...files,), },
    );

    expect(card,).not.toBeNull();
    expect(assigned,).toEqual([file,],);
    expect(reviewText(bodyChildren,),).toEqual([
      "Import this file?",
      "File: card.json",
      "Nothing is imported until you confirm.",
    ],);
  });

  test("prefills the URL input without touching the file input", () => {
    const { modal, doc, urlInput, } = createFakeModal();
    let assignedFiles = 0;
    applyIntakeReview(
      modal as unknown as Element,
      { kind: "url", url: "https://example.com/card.png", title: "Card", },
      {
        assignFiles: () => {
          assignedFiles += 1;
        },
      },
    );

    expect(urlInput.value,).toBe("https://example.com/card.png",);
    expect(assignedFiles,).toBe(0,);
    expect(doc.createElement,).toBeDefined();
  });
});

describe("showIntakeReview", () => {
  test("opens an existing import modal without refetching the partial", async () => {
    const { modal, fileInput, } = createFakeModal();
    const doc = {
      querySelector(selector: string,) {
        return selector === "#import-modal" ? modal : null;
      },
    };

    let opened = "";
    let loaded = 0;
    const deps: IntakeModalDeps = {
      document: doc as unknown as Document,
      loadModal: async () => {
        loaded += 1;
        return "<div>";
      },
      openModal: (id,) => {
        opened = id;
      },
      assignFiles: () => {},
    };

    const card = await showIntakeReview({
      kind: "files",
      files: [{ name: "card.json", file: makeFile("card.json",), },],
    }, deps,);

    expect(card,).not.toBeNull();
    expect(opened,).toBe("import-modal",);
    expect(loaded,).toBe(0,);
    expect(fileInput.value,).toBe("",);
  });

  test("mounts the existing partial lazily, initializes it, and opens the modal", async () => {
    const { modal, bodyChildren, } = createFakeModal();
    let mounted = false;
    let htmlValue = "";
    const container = {
      get innerHTML() {
        return htmlValue;
      },
      set innerHTML(value: string,) {
        htmlValue = value;
        mounted = true;
      },
    };

    const doc = {
      querySelector(selector: string,) {
        if (selector === "#modal-container") { return container; }
        if (selector === "#import-modal") { return mounted ? modal : null; }
        return null;
      },
    };

    const initCalls: unknown[] = [];
    const deps: IntakeModalDeps = {
      document: doc as unknown as Document,
      loadModal: async () => '<div id="import-modal"></div>',
      openModal: () => {},
      initTree: (root,) => {
        initCalls.push(root,);
      },
      assignFiles: () => {},
    };

    const card = await showIntakeReview({ kind: "url", url: "https://example.com/card.png", }, deps,);
    expect(card,).not.toBeNull();
    expect(initCalls,).toEqual([container,],);
    expect(reviewText(bodyChildren,)[0],).toBe("Import shared link?",);
    expect(container.innerHTML,).toBe('<div id="import-modal"></div>',);
  });

  test("does not mount or open when the partial loader returns no html", async () => {
    let htmlValue = "sentinel";
    const container = {
      get innerHTML() {
        return htmlValue;
      },
      set innerHTML(value: string,) {
        htmlValue = value;
      },
    };

    const doc = {
      querySelector(selector: string,) {
        if (selector === "#modal-container") { return container; }
        return null; // no #import-modal
      },
    };

    let initCalls = 0;
    let opened = "";
    let loadCalls = 0;
    const deps: IntakeModalDeps = {
      document: doc as unknown as Document,
      loadModal: async () => {
        loadCalls += 1;
        return null;
      },
      openModal: (id,) => {
        opened = id;
      },
      initTree: () => {
        initCalls += 1;
      },
      assignFiles: () => {},
    };

    const card = await showIntakeReview({ kind: "url", url: "https://example.com/card.png", }, deps,);

    expect(loadCalls,).toBe(1,);
    expect(card,).toBeNull();
    expect(htmlValue,).toBe("sentinel",); // missing partial => no mount
    expect(initCalls,).toBe(0,);
    expect(opened,).toBe("",);
  });
});

describe("handleLaunchFiles", () => {
  test("turns file handles into a review screen with filenames", async () => {
    const { modal, bodyChildren, } = createFakeModal();
    const assigned: File[] = [];
    const doc = {
      querySelector(selector: string,) {
        return selector === "#import-modal" ? modal : null;
      },
    };

    const deps: IntakeModalDeps = {
      document: doc as unknown as Document,
      openModal: () => {},
      assignFiles: (_input, files,) => assigned.push(...files,),
    };

    const card = await handleLaunchFiles(
      { files: [{ getFile: async () => makeFile("shared.json",), },], },
      deps,
    );

    expect(card,).not.toBeNull();
    expect(reviewText(bodyChildren,),).toContain("File: shared.json",);
    expect(assigned.map((file,) => file.name),).toEqual(["shared.json",],);
  });

  test("returns null without opening a modal when no files are launched", async () => {
    let opened = 0;
    const card = await handleLaunchFiles({ files: [], }, {
      openModal: () => {
        opened += 1;
      },
    },);

    expect(card,).toBeNull();
    expect(opened,).toBe(0,);
  });
});

describe("initFileHandlerIntake", () => {
  test("registers a launchQueue consumer when available", () => {
    let consumer: unknown = null;
    const target = {
      launchQueue: {
        setConsumer(fn: unknown,) {
          consumer = fn;
        },
      },
    };

    initFileHandlerIntake(target,);
    expect(typeof consumer,).toBe("function",);
  });

  test("no-ops without launchQueue", () => {
    expect(() => initFileHandlerIntake({},)).not.toThrow();
  });
});

describe("initPwaIntake", () => {
  test("wires the global launchQueue consumer", () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, "launchQueue",);
    let consumer: unknown = null;
    Object.defineProperty(globalThis, "launchQueue", {
      configurable: true,
      value: {
        setConsumer(fn: unknown,) {
          consumer = fn;
        },
      },
    },);

    try {
      initPwaIntake({},);
      expect(typeof consumer,).toBe("function",);
    } finally {
      if (previous) { Object.defineProperty(globalThis, "launchQueue", previous,); }
      else { Reflect.deleteProperty(globalThis, "launchQueue",); }
    }
  });
});
