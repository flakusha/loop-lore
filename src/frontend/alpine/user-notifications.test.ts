// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test as bunTest, } from "bun:test";
import { syncAppBadge, } from "./user-notifications";
import { parseBellEvent, subscribeBellStream, } from "./user-notifications-stream";

// Serial: tests swap globalThis apiFetch/EventSource per test — --concurrent interleaving breaks them.
const test = bunTest.serial;

type ApiFetchMock = (url: string, opts?: RequestInit,) => Promise<Response>;

type NotifItem = { id: string; type: string; title: string; body: string | null; link: string | null; read: number };

type Bell = {
  open: boolean;
  unreadCount: number;
  items: NotifItem[];
  refresh(): Promise<void>;
  /** Subscribes to the shared SSE dispatcher; returns the unsubscribe function. */
  connect(): () => void;
  /** Alpine init; returns the destroy cleanup. */
  init(): () => void;
  toggle(): void;
  iconFor(type: string,): string;
  markRead(id: string,): Promise<void>;
  markAllRead(): Promise<void>;
  dismiss(id: string,): Promise<void>;
  goTo(link: string | null,): void;
};

type Prefs = {
  loaded: boolean;
  saving: boolean;
  enabled: Record<string, boolean>;
  mutedWorlds: string[];
  types: { key: string; label: string }[];
  refresh(): Promise<void>;
  toggleType(key: string,): Promise<void>;
  toggleMuteWorld(worldId: string,): Promise<void>;
  save(): Promise<void>;
};

const globalState = globalThis as unknown as {
  apiFetch?: ApiFetchMock;
  showToast?: (t: string, m: string,) => void;
  EventSource?: unknown;
  location?: { assign: (u: string,) => void };
};

const originalFetch = globalState.apiFetch;
const originalToast = globalState.showToast;
const originalEventSource = globalState.EventSource;
const originalLocation = globalState.location;
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator",);
let badgeSetCalls: number[] = [];
let badgeClearCalls = 0;
let badgeMode: "ok" | "throw" | "reject" = "ok";

function installBadgeNavigator(): void {
  Object.defineProperty(globalThis, "navigator", {
    value: {
      setAppBadge: (count?: number,) => {
        if (badgeMode === "throw") { throw new Error("badge refused",); }
        if (badgeMode === "reject") { return Promise.reject(new Error("badge refused",),); }
        badgeSetCalls.push(count ?? 0,);
        return Promise.resolve();
      },
      clearAppBadge: () => {
        if (badgeMode === "throw") { throw new Error("badge refused",); }
        if (badgeMode === "reject") { return Promise.reject(new Error("badge refused",),); }
        badgeClearCalls += 1;
        return Promise.resolve();
      },
    },
    configurable: true,
    writable: true,
  },);
}

let calls: { url: string; opts?: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);
let toasts: { type: string; message: string }[] = [];

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  // Never reset: lets late-file tests reach the module-level shared stream
  // that persists across beforeEach() resets.
  static all: FakeEventSource[] = [];
  url: string;
  closed = false;
  listeners = new Map<string, ((ev: { data: string },) => void)[]>();
  constructor(url: string,) {
    this.url = url;
    FakeEventSource.instances.push(this,);
    FakeEventSource.all.push(this,);
  }
  addEventListener(type: string, cb: (ev: { data: string },) => void,) {
    const list = this.listeners.get(type,) ?? [];
    list.push(cb,);
    this.listeners.set(type, list,);
  }
  removeEventListener(type: string, cb: (ev: { data: string },) => void,) {
    const list = (this.listeners.get(type,) ?? []).filter((l,) => l !== cb);
    this.listeners.set(type, list,);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: string,) {
    for (const cb of this.listeners.get(type,) ?? []) { cb({ data, },); }
  }
}

beforeEach(() => {
  calls = [];
  toasts = [];
  handler = async () => Response.json({},);
  FakeEventSource.instances = [];
  badgeSetCalls = [];
  badgeClearCalls = 0;
  badgeMode = "ok";
  installBadgeNavigator();
  globalState.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  globalState.showToast = (type, message,) => {
    toasts.push({ type, message, },);
  };

  globalState.EventSource = FakeEventSource as unknown as typeof EventSource;
},);

afterEach(() => {
  globalState.apiFetch = originalFetch;
  globalState.showToast = originalToast;
  globalState.EventSource = originalEventSource;
  globalState.location = originalLocation;
  if (originalNavigator) {
    Object.defineProperty(globalThis, "navigator", originalNavigator,);
  } else {
    delete (globalThis as unknown as Record<string, unknown>).navigator;
  }
},);

const bellFactory = () => (globalThis as unknown as { notificationsBell: () => Bell }).notificationsBell();
const prefsFactory = () => (globalThis as unknown as { notificationPrefs: () => Prefs }).notificationPrefs();
// Runs before the SSE-connect suite on purpose: these tests fully unsubscribe,
// which closes and drops the module-level stream, and the suites below must
// keep working with connect() re-opening it.
describe("notificationsBell subscriber lifecycle", () => {
  const snapshot = (items: NotifItem[],) => items.map((i,) => i.id);
  const payload = JSON.stringify({
    unreadCount: 1,
    items: [
      { id: "n", type: "system", title: "n", body: null, link: null, read: 0, },
    ],
  },);

  test("N mount/teardown cycles leave one listener and zero live subscribers", () => {
    for (let cycle = 0; cycle < 5; cycle += 1) {
      const bell = bellFactory();
      const unsubscribe = bell.connect();
      const source = FakeEventSource.all[FakeEventSource.all.length - 1] as FakeEventSource;
      // The shared dispatcher binds exactly one listener regardless of mounts.
      expect(source.listeners.get("notifications",)!.length,).toBe(1,);

      unsubscribe();
      expect(bell.unreadCount,).toBe(0,);
    }

    // Last unsubscribe closed the stream; nothing keeps listening.
    const last = FakeEventSource.all[FakeEventSource.all.length - 1] as FakeEventSource;
    expect(last.closed,).toBe(true,);
    expect(last.listeners.get("notifications",)!.length,).toBe(0,);
  });

  test("a disposed instance receives no further events", () => {
    const bellA = bellFactory();
    const bellB = bellFactory();
    const unsubA = bellA.connect();
    const unsubB = bellB.connect();
    const source = FakeEventSource.all[FakeEventSource.all.length - 1] as FakeEventSource;

    unsubA();
    source.emit("notifications", payload,);

    expect(snapshot(bellA.items,),).toEqual([],);
    expect(snapshot(bellB.items,),).toEqual(["n",],);

    unsubB();
  });

  test("two concurrently mounted instances each receive an event exactly once", () => {
    const bellA = bellFactory();
    const bellB = bellFactory();
    const unsubA = bellA.connect();
    const unsubB = bellB.connect();
    const source = FakeEventSource.all[FakeEventSource.all.length - 1] as FakeEventSource;

    source.emit("notifications", payload,);

    expect(snapshot(bellA.items,),).toEqual(["n",],);
    expect(snapshot(bellB.items,),).toEqual(["n",],);
    expect(bellA.unreadCount,).toBe(1,);
    expect(bellB.unreadCount,).toBe(1,);

    unsubA();
    unsubB();
  });

  test("a throwing subscriber does not block the others", () => {
    const originalConsoleError = console.error;
    console.error = () => {};
    try {
      // The bad subscriber is registered FIRST: a dispatcher that aborts on
      // throw would swallow the event before the bell handler ever sees it.
      const badUnsub = subscribeBellStream(() => {
        throw new Error("boom",);
      },);

      const bell = bellFactory();
      const unsub = bell.connect();
      const source = FakeEventSource.all[FakeEventSource.all.length - 1] as FakeEventSource;

      source.emit("notifications", payload,);

      expect(snapshot(bell.items,),).toEqual(["n",],);

      badUnsub();
      unsub();
    } finally {
      console.error = originalConsoleError;
    }
  });

  test("re-connect after the last subscriber left reopens the stream", () => {
    const beforeCount = FakeEventSource.all.length;
    const bell = bellFactory();
    const unsubscribe = bell.connect();

    // Previous tests drained the subscribers, so this is a brand-new stream.
    expect(FakeEventSource.all.length,).toBe(beforeCount + 1,);
    const source = FakeEventSource.all[FakeEventSource.all.length - 1] as FakeEventSource;
    expect(source.closed,).toBe(false,);

    source.emit("notifications", payload,);
    expect(snapshot(bell.items,),).toEqual(["n",],);

    unsubscribe();
    expect(source.closed,).toBe(true,);
  });
});

describe("notificationsBell refresh", () => {
  test("loads items and computes unreadCount", async () => {
    handler = async () =>
      Response.json({
        items: [
          { id: "1", type: "system", title: "a", body: null, link: null, read: 0, },
          { id: "2", type: "system", title: "b", body: null, link: null, read: 1, },
        ],
      },);

    const bell = bellFactory();
    await bell.refresh();
    expect(bell.items.length,).toBe(2,);
    expect(bell.unreadCount,).toBe(1,);
  });

  test("non-ok response leaves state", async () => {
    handler = async () => new Response(null, { status: 500, },);
    const bell = bellFactory();
    bell.items = [{ id: "x", type: "system", title: "x", body: null, link: null, read: 0, },];
    bell.unreadCount = 1;
    await bell.refresh();
    expect(bell.items.length,).toBe(1,);
    expect(bell.unreadCount,).toBe(1,);
  });
});

describe("notificationsBell connect", () => {
  let sseBell: Bell;
  let source: FakeEventSource;

  test("opens EventSource at notifications stream endpoint", () => {
    sseBell = bellFactory();
    sseBell.connect();
    expect(FakeEventSource.instances.length,).toBe(1,);
    source = FakeEventSource.instances[0] as FakeEventSource;
    expect(source.url,).toBe("/api/v1/notifications/stream",);
  });

  test("SSE notifications event updates items and unreadCount", () => {
    const src = (FakeEventSource.instances[0] ?? source) as FakeEventSource;
    sseBell.items = [{ id: "old", type: "system", title: "old", body: null, link: null, read: 0, },];
    src.emit(
      "notifications",
      JSON.stringify({
        unreadCount: 2,
        items: [
          { id: "old", type: "system", title: "old", body: null, link: null, read: 0, },
          { id: "new", type: "system", title: "newtitle", body: null, link: null, read: 0, },
        ],
      },),
    );

    expect(sseBell.items.length,).toBe(2,);
    expect(sseBell.unreadCount,).toBe(2,);
    expect(badgeSetCalls,).toEqual([2,],);
    expect(toasts.length,).toBe(1,);
    expect(toasts[0]!.message,).toBe("newtitle",);
  });

  test("SSE valid empty snapshot clears items, unread count and badge", () => {
    const src = (FakeEventSource.instances[0] ?? source) as FakeEventSource;
    src.emit("notifications", JSON.stringify({ unreadCount: 0, items: [], },),);
    expect(sseBell.items.length,).toBe(0,);
    expect(sseBell.unreadCount,).toBe(0,);
    expect(badgeClearCalls,).toBe(1,);
  });

  test("SSE malformed event is ignored", () => {
    const src = (FakeEventSource.instances[0] ?? source) as FakeEventSource;
    sseBell.items = [{ id: "keep", type: "system", title: "keep", body: null, link: null, read: 0, },];
    sseBell.unreadCount = 1;

    src.emit("notifications", JSON.stringify({ unreadCount: 0, },),);
    src.emit("notifications", "{not-json",);
    expect(sseBell.items.length,).toBe(1,);
    expect(sseBell.unreadCount,).toBe(1,);
    expect(badgeSetCalls,).toEqual([],);
    expect(badgeClearCalls,).toBe(0,);
  });

  test("SSE update at zero unread clears the app badge", () => {
    const src = (FakeEventSource.instances[0] ?? source) as FakeEventSource;
    src.emit(
      "notifications",
      JSON.stringify({
        unreadCount: 0,
        items: [
          { id: "old", type: "system", title: "old", body: null, link: null, read: 1, },
        ],
      },),
    );

    expect(sseBell.unreadCount,).toBe(0,);
    expect(badgeClearCalls,).toBe(1,);
  });
});

describe("notificationsBell markRead/markAllRead/dismiss", () => {
  test("markRead patches and updates item + count", async () => {
    handler = async () => Response.json({},);
    const bell = bellFactory();
    bell.items = [
      { id: "1", type: "system", title: "a", body: null, link: null, read: 0, },
      { id: "2", type: "system", title: "b", body: null, link: null, read: 0, },
    ];

    bell.unreadCount = 2;
    await bell.markRead("1",);
    expect(calls[0]!.url,).toBe("/api/v1/notifications/1",);
    expect(bell.items[0]!.read,).toBe(1,);
    expect(bell.unreadCount,).toBe(1,);
  });

  test("markAllRead clears unread", async () => {
    handler = async () => Response.json({},);
    const bell = bellFactory();
    bell.items = [{ id: "1", type: "system", title: "a", body: null, link: null, read: 0, },];
    bell.unreadCount = 1;
    await bell.markAllRead();
    expect(calls[0]!.url,).toBe("/api/v1/notifications/read-all",);
    expect(bell.unreadCount,).toBe(0,);
    expect(bell.items[0]!.read,).toBe(1,);
  });

  test("markRead keeps state and toasts on non-ok response", async () => {
    handler = async () => new Response(null, { status: 404, },);
    const bell = bellFactory();
    bell.items = [{ id: "1", type: "system", title: "a", body: null, link: null, read: 0, },];
    bell.unreadCount = 1;

    await bell.markRead("1",);
    expect(bell.items[0]!.read,).toBe(0,);
    expect(bell.unreadCount,).toBe(1,);
    expect(toasts.length,).toBeGreaterThan(0,);
    expect(toasts[0]!.type,).toBe("error",);
  });

  test("markRead keeps state and toasts on network failure", async () => {
    handler = async () => {
      throw new Error("offline",);
    };

    const bell = bellFactory();
    bell.items = [{ id: "1", type: "system", title: "a", body: null, link: null, read: 0, },];
    bell.unreadCount = 1;

    await bell.markRead("1",);
    expect(bell.items[0]!.read,).toBe(0,);
    expect(bell.unreadCount,).toBe(1,);
    expect(toasts.length,).toBeGreaterThan(0,);
    expect(toasts[0]!.type,).toBe("error",);
  });

  test("markAllRead keeps state and toasts on non-ok response", async () => {
    handler = async () => new Response(null, { status: 404, },);
    const bell = bellFactory();
    bell.items = [{ id: "1", type: "system", title: "a", body: null, link: null, read: 0, },];
    bell.unreadCount = 1;

    await bell.markAllRead();
    expect(bell.items[0]!.read,).toBe(0,);
    expect(bell.unreadCount,).toBe(1,);
    expect(toasts.length,).toBeGreaterThan(0,);
    expect(toasts[0]!.type,).toBe("error",);
  });

  test("dismiss keeps the item and toasts on non-ok response", async () => {
    handler = async () => new Response(null, { status: 404, },);
    const bell = bellFactory();
    bell.items = [
      { id: "1", type: "system", title: "a", body: null, link: null, read: 0, },
      { id: "2", type: "system", title: "b", body: null, link: null, read: 1, },
    ];

    bell.unreadCount = 1;

    await bell.dismiss("1",);
    expect(bell.items.length,).toBe(2,);
    expect(bell.unreadCount,).toBe(1,);
    expect(toasts.length,).toBeGreaterThan(0,);
    expect(toasts[0]!.type,).toBe("error",);
  });

  test("dismiss removes item and recomputes count", async () => {
    handler = async () => Response.json({},);
    const bell = bellFactory();
    bell.items = [
      { id: "1", type: "system", title: "a", body: null, link: null, read: 0, },
      { id: "2", type: "system", title: "b", body: null, link: null, read: 1, },
    ];

    bell.unreadCount = 1;
    await bell.dismiss("1",);
    expect(bell.items.length,).toBe(1,);
    expect(bell.items[0]!.id,).toBe("2",);
    expect(bell.unreadCount,).toBe(0,);
  });
});

describe("notificationsBell helpers", () => {
  test("iconFor returns known icon or default", () => {
    const bell = bellFactory();
    expect(bell.iconFor("mention",),).toBe("@",);
    expect(bell.iconFor("nope",),).toBe("i",);
  });

  test("toggle flips open and refreshes when opened", async () => {
    handler = async () => Response.json({ items: [], },);
    const bell = bellFactory();
    bell.open = false;
    bell.toggle();
    expect(bell.open,).toBe(true,);
    expect(calls.length,).toBeGreaterThan(0,);
  });

  test("goTo assigns location and closes", () => {
    const assignCalls: string[] = [];
    globalState.location = {
      assign: (u: string,) => {
        assignCalls.push(u,);
      },
    };

    const bell = bellFactory();
    bell.open = true;
    bell.goTo("/x",);
    expect(assignCalls,).toEqual(["/x",],);
    expect(bell.open,).toBe(false,);
  });
});

describe("notificationPrefs", () => {
  test("uses the shared notification-type table (incl. blog types)", () => {
    const prefs = prefsFactory();
    expect(Array.isArray(prefs.types,),).toBe(true,);
    const keys = prefs.types.map((row,) => row.key);
    expect(keys,).toContain("mention",);
    expect(keys,).toContain("blog_post",);
    expect(keys,).toContain("blog_comment",);
    const bell = bellFactory();
    expect(bell.iconFor("blog_post",),).toBe("B",);
    expect(bell.iconFor("blog_comment",),).toBe("✎",);
    expect(prefs.loaded,).toBe(false,);
  });

  test("refresh loads enabled and mutedWorlds", async () => {
    handler = async () => Response.json({ enabled: { mention: true, }, mutedWorlds: ["w1",], },);
    const prefs = prefsFactory();
    await prefs.refresh();
    expect(prefs.enabled,).toEqual({ mention: true, },);
    expect(prefs.mutedWorlds,).toEqual(["w1",],);
    expect(prefs.loaded,).toBe(true,);
  });

  test("refresh non-ok leaves state", async () => {
    handler = async () => new Response(null, { status: 404, },);
    const prefs = prefsFactory();
    prefs.loaded = true;
    await prefs.refresh();
    expect(prefs.loaded,).toBe(true,);
  });

  test("toggleType flips and saves", async () => {
    handler = async () => Response.json({},);
    const prefs = prefsFactory();
    prefs.enabled = {};
    await prefs.toggleType("mention",);
    expect(prefs.enabled.mention,).toBe(true,);
    expect(calls.some((c,) => c.url === "/api/v1/notifications/preferences" && c.opts?.method === "PATCH"),).toBe(
      true,
    );
  });

  test("toggleMuteWorld adds then removes", async () => {
    handler = async () => Response.json({},);
    const prefs = prefsFactory();
    prefs.mutedWorlds = [];
    await prefs.toggleMuteWorld("w1",);
    expect(prefs.mutedWorlds,).toContain("w1",);
    await prefs.toggleMuteWorld("w1",);
    expect(prefs.mutedWorlds,).not.toContain("w1",);
  });

  test("save sets saving false after", async () => {
    handler = async () => Response.json({},);
    const prefs = prefsFactory();
    await prefs.save();
    expect(prefs.saving,).toBe(false,);
  });
});

describe("notificationsBell app badge sync", () => {
  test("refresh sets a positive unread count and clears at zero", async () => {
    handler = async () =>
      Response.json({
        items: [
          { id: "1", type: "system", title: "a", body: null, link: null, read: 0, },
          { id: "2", type: "system", title: "b", body: null, link: null, read: 0, },
        ],
      },);

    const bell = bellFactory();
    await bell.refresh();
    expect(badgeSetCalls,).toEqual([2,],);
    expect(badgeClearCalls,).toBe(0,);

    handler = async () =>
      Response.json({
        items: [{ id: "1", type: "system", title: "a", body: null, link: null, read: 1, },],
      },);

    await bell.refresh();
    expect(badgeClearCalls,).toBe(1,);
  });

  test("markRead, dismiss and markAllRead mirror the unread count", async () => {
    handler = async () => Response.json({},);
    const bell = bellFactory();
    bell.items = [
      { id: "1", type: "system", title: "a", body: null, link: null, read: 0, },
      { id: "2", type: "system", title: "b", body: null, link: null, read: 0, },
    ];

    bell.unreadCount = 2;

    await bell.markRead("1",);
    expect(badgeSetCalls,).toEqual([1,],);

    await bell.dismiss("2",);
    expect(badgeClearCalls,).toBe(1,);

    bell.items = [{ id: "3", type: "system", title: "c", body: null, link: null, read: 0, },];
    bell.unreadCount = 1;
    await bell.markAllRead();
    expect(badgeClearCalls,).toBe(2,);
  });

  test("unsupported browsers are ignored without throwing", () => {
    Object.defineProperty(globalThis, "navigator", {
      value: {},
      configurable: true,
      writable: true,
    },);

    expect(() => syncAppBadge(3,)).not.toThrow();
    expect(() => syncAppBadge(0,)).not.toThrow();
    expect(badgeSetCalls,).toEqual([],);
    expect(badgeClearCalls,).toBe(0,);
  });

  test("badge failures are non-fatal on refresh and markAllRead", async () => {
    handler = async () =>
      Response.json({
        items: [{ id: "1", type: "system", title: "a", body: null, link: null, read: 0, },],
      },);

    const bell = bellFactory();

    badgeMode = "throw";
    await bell.refresh();
    expect(bell.unreadCount,).toBe(1,);

    badgeMode = "reject";
    await bell.markAllRead();
    expect(bell.unreadCount,).toBe(0,);
    await Promise.resolve();
  });
});

// Placed last on purpose: the module-level stream singleton persists across
// tests, so this describe runs only after the SSE-connect tests have created
// it and asserts reuse + per-instance listener binding against that shared
// stream (reachable via the never-reset FakeEventSource.all registry).
describe("notificationsBell stream binding per instance", () => {
  test("a second bell reuses the shared stream and binds its own listener", () => {
    const before = FakeEventSource.all.length;
    const bellA = bellFactory();
    const bellB = bellFactory();
    bellA.connect();
    bellB.connect();

    // No new SSE connection even with two fresh component instances.
    expect(FakeEventSource.all.length,).toBe(before,);

    const shared = FakeEventSource.all[FakeEventSource.all.length - 1] as FakeEventSource;
    shared.emit(
      "notifications",
      JSON.stringify({
        unreadCount: 3,
        items: [
          { id: "p", type: "system", title: "p", body: null, link: null, read: 0, },
        ],
      },),
    );

    expect(bellA.items.map((i,) => i.id),).toEqual(["p",],);
    expect(bellB.items.map((i,) => i.id),).toEqual(["p",],);
    expect(bellA.unreadCount,).toBe(3,);
    expect(bellB.unreadCount,).toBe(3,);
  });
});

describe("parseBellEvent", () => {
  test("parses a valid notifications payload", () => {
    const parsed = parseBellEvent(JSON.stringify({
      unreadCount: 2,
      items: [{ id: "n1", type: "system", title: "Hi", body: null, link: null, read: 0, },],
    },),);

    expect(parsed.valid,).toBe(true,);
    expect(parsed.unreadCount,).toBe(2,);
    expect(parsed.items?.map((i,) => i.id),).toEqual(["n1",],);
  });

  test("reports invalid for malformed JSON", () => {
    const parsed = parseBellEvent("not-json",);
    expect(parsed.valid,).toBe(false,);
    expect(parsed.unreadCount,).toBe(0,);
    expect(parsed.items,).toEqual([],);
  });

  test("reports invalid for a schema-mismatched payload", () => {
    const parsed = parseBellEvent(JSON.stringify({ unreadCount: "many", items: [], },),);
    expect(parsed.valid,).toBe(false,);
  });
});
