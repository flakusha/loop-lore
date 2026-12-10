// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser E2E: in-chat canvas + VN write-back + panel round-trips.
 *
 * Four flows no browser spec covered before (TASK-browser-coverage-for-canvas-and-vn-writeback):
 *  1. the 2D game canvas renders a seeded game state and a token click fills the detail panel;
 *  2. a VN choice selection changes the chat location through the existing `PUT /chats/:id/location`;
 *  3. a REAL `pending_choice` 409 from the turn send gate — no writable pending flag, a real
 *     `vn_choices` row the server gate reads — and the recovery it is supposed to trigger;
 *  4. the in-chat inventory panel and the battle panel open and one action each round-trips
 *     through the server.
 *
 * Every scenario seeds its own fresh chat (random ids, unique names) and asserts against real
 * server responses / persisted rows. No production code is stubbed.
 *
 * Three of the four acceptance criteria are blocked by production defects on `dev`. Each is left
 * as an explicit skipped test whose body is the real scenario, with the blocker cited inline:
 *  - canvas render/click — `src/routes/game-state.ts:73` answers `{ data: latest }` while
 *    `src/frontend/alpine/game-canvas/index.ts:211-219` assigns the whole body to
 *    `component.gameState` and reads `payload.state` (`_draw` reads `payload.state.grid`), so a
 *    seeded snapshot makes the component throw `Cannot read properties of undefined (reading
 *    'grid')` and nothing is drawn or clickable;
 *  - choice → location PUT — `src/frontend/vn/choice-cards-select.ts:157` destructures
 *    `{ choice, locationId }` out of `data.choice ?? data.data`, and the route answers
 *    `{ choice, locationId, appliedAt }` (`src/routes/chats/vn-choices.ts:224-228`), so
 *    `data.choice` IS the choice: `returned` is undefined, `returned.label` throws, the catch
 *    toasts "Failed to select choice" and `applyLocationConsequence` never runs. Observed: the
 *    selection persists, no `PUT /chats/:id/location` is ever issued;
 *  - 409 recovery — `src/frontend/fe-fetch.ts:155-174` throws on every non-2xx and never returns
 *    the `Response`, so `src/frontend/alpine/chat-send.ts:326-332` (the `vn:navigate-to-scene`
 *    dispatch) is unreachable: the composer lands in its catch and toasts "Network error".
 *
 * The server halves of the blocked criteria ARE covered below (real 409 contract, real choice
 * selection write-back).
 */

import type { Page, } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { type BrowserTestContext, createBrowserTest, } from "../../helpers/browser-server";
import { trackPageErrors, waitForAlpineReady, } from "../../helpers/htmx-alpine";
import { SEED, } from "../../helpers/seed";

/**
 * Console noise the chat view emits by design: the game-state 404 on a chat without a
 * snapshot, the location-state 404 of an unseeded location, the 409 the send gate raises, and
 * unauthenticated probes.
 */
const NOISE_ALLOWLIST = [
  /404 \(Not Found\)/,
  /409 \(Conflict\)/,
  /401 \(Unauthorized\)/,
  /Failed to load resource/,
];

/** The parts of the canvas Alpine component this spec reads. */
interface CanvasComponentData {
  _cellSize: (canvas: HTMLCanvasElement,) => number;
  gameState: { state: { entities: { x: number; y: number }[] } } | null;
  zones?: { id: string }[];
}

/** Recorder the skipped 409-recovery scenario writes into. */
interface NavRecorder {
  __navSceneIndexes?: number[];
}

/** Read `data.sceneIndex` out of an untyped JSON body; null when absent or not a number. */
function sceneIndexOf(body: unknown,): number | null {
  if (typeof body !== "object" || body === null || !("data" in body)) { return null; }
  const data = body.data;
  if (typeof data !== "object" || data === null || !("sceneIndex" in data)) { return null; }
  return typeof data.sceneIndex === "number" ? data.sceneIndex : null;
}

/** Read `data.reason` out of an untyped JSON body; null when absent or not a string. */
function reasonOf(body: unknown,): string | null {
  if (typeof body !== "object" || body === null || !("data" in body)) { return null; }
  const data = body.data;
  if (typeof data !== "object" || data === null || !("reason" in data)) { return null; }
  return typeof data.reason === "string" ? data.reason : null;
}

let ctx: BrowserTestContext;
const runTag = crypto.randomUUID().slice(0, 8,);

beforeAll(async () => {
  ctx = await createBrowserTest();
}, 90_000,);

afterAll(async () => {
  await ctx?.close();
},);

type ChatOverrides = {
  world_id?: string;
  current_location_id?: string;
  gm_config?: string;
};

/** Seed a fresh direct chat owned by the solo user. */
async function seedChat(name: string, overrides: ChatOverrides = {},): Promise<string> {
  const id = crypto.randomUUID();
  await ctx.db
    .insertInto("chats",)
    .values({
      id,
      name: `${name} ${runTag}`,
      type: "direct",
      mode: "story",
      created_by: SEED.solo.id,
      ...overrides,
    },)
    .execute();

  await ctx.db
    .insertInto("chat_owners",)
    .values({ chat_id: id, user_id: SEED.solo.id, },)
    .execute();

  await ctx.db
    .insertInto("chat_participants",)
    .values({ chat_id: id, actor_id: SEED.solo.id, role_in_chat: "owner", },)
    .execute();

  return id;
}

/** Seed one confirmed message so the VN renderer has a scene to render. */
async function seedMessage(chatId: string, content: string,): Promise<void> {
  await ctx.db
    .insertInto("messages",)
    .values({
      id: crypto.randomUUID(),
      chat_id: chatId,
      actor_id: SEED.solo.id,
      role: "user",
      content,
      content_format: "markdown",
      content_type: "text",
      content_encoding: "identity",
      status: "confirmed",
      visibility: "visible",
    },)
    .execute();
}

/** Open a seeded chat in the browser view. */
async function openChat(page: Page, chatId: string,): Promise<void> {
  await page.goto(`${ctx.url}/views/chat?chatid=${chatId}`, {
    waitUntil: "domcontentloaded",
    timeout: 30_000,
  },);

  await page.locator("[data-testid='chat-header']",).waitFor({ state: "attached", timeout: 30_000, },);
  await waitForAlpineReady(page, 15_000,);
}

/**
 * Open the chat-settings modal. The header button dispatches a `document` event that the
 * chat-panels component listens for; on a directly-opened chat the listener can still be
 * wiring up, so a click may land before it exists — a player simply clicks again.
 */
async function openChatSettingsModal(page: Page,): Promise<void> {
  const modal = page.locator("[data-testid='chat-settings-modal']",);
  for (let attempt = 0; attempt < 5; attempt++) {
    await page.click("[data-testid='toggle-chat-settings']",);
    try {
      await modal.waitFor({ state: "visible", timeout: 4_000, },);
      return;
    } catch {
      // listener not wired yet — click again
    }
  }

  throw new Error("chat-settings modal never opened",);
}

/** Seed a world with two locations and a VN chat standing in the first one. */
async function seedVnChat(name: string,): Promise<{
  chatId: string;
  fromLocationId: string;
  toLocationId: string;
  choiceId: string;
}> {
  const worldId = crypto.randomUUID();
  const fromLocationId = crypto.randomUUID();
  const toLocationId = crypto.randomUUID();

  await ctx.db
    .insertInto("worlds",)
    .values({
      id: worldId,
      owner_id: SEED.solo.id,
      name: `VN World ${runTag}`,
      description: "world for the VN choice write-back spec",
      publication_status: "published",
    },)
    .execute();

  await ctx.db
    .insertInto("locations",)
    .values([
      {
        id: fromLocationId,
        world_id: worldId,
        name: `Tavern ${runTag}`,
        description: "start",
        publication_status: "published",
      },
      {
        id: toLocationId,
        world_id: worldId,
        name: `Keep ${runTag}`,
        description: "destination",
        publication_status: "published",
      },
    ],)
    .execute();

  const chatId = await seedChat(name, {
    world_id: worldId,
    current_location_id: fromLocationId,
    gm_config: JSON.stringify({ renderingOverride: "visual_novel", vnChoicesEnabled: true, },),
  },);

  // One message → one scene, so the pending card's scene index is 0.
  await seedMessage(chatId, `scene one ${runTag}`,);

  const choiceId = crypto.randomUUID();
  await ctx.db
    .insertInto("vn_choices",)
    .values({
      id: choiceId,
      chat_id: chatId,
      scene_index: 0,
      label: `Ride to the keep ${runTag}`,
      description: null,
      consequences: JSON.stringify({ location: toLocationId, },),
      status: "available",
      created_at: new Date().toISOString(),
    },)
    .execute();

  return { chatId, fromLocationId, toLocationId, choiceId, };
}

/** Render the seeded VN chat (VN mode mounts on a settings save) and wait for its choice card. */
async function renderChoiceCard(page: Page, chatId: string,): Promise<void> {
  await openChat(page, chatId,);
  // VN mode renders on a settings save (the only production caller of updateVnMode), which is
  // the path a player takes.
  await openChatSettingsModal(page,);
  await page.click("[data-testid='settings-save-btn']",);
  await page.locator("[data-testid='chat-settings-modal']",).waitFor({ state: "hidden", timeout: 15_000, },);

  const card = page.locator(".vn-choice-card",).first();
  await card.waitFor({ state: "visible", timeout: 20_000, },);
}

describe("Canvas and VN write-back", () => {
  // BLOCKED on dev: the game-state GET wraps the snapshot in `{ data }` while the canvas
  // component reads `payload.state` (see the header comment). The body below is the real
  // scenario and starts passing once the envelope is unwrapped on either side.
  test(
    "seeded game state renders in the canvas and a token click fills the detail panel",
    async () => {
      const chatId = await seedChat("Canvas E2E",);

      await ctx.db
        .insertInto("game_states",)
        .values({
          chat_id: chatId,
          message_id: null,
          location_id: null,
          state: JSON.stringify({
            grid: { width: 10, height: 10, },
            entities: [{ id: "hero", name: `Canvas Hero ${runTag}`, kind: "pc", x: 2, y: 3, },],
          },),
        },)
        .execute();

      const page = await ctx.openPage();
      const errors = trackPageErrors(page, { allowlist: NOISE_ALLOWLIST, },);

      try {
        await openChat(page, chatId,);

        // The component polls `GET /chats/:id/game-state`; wait for the real payload.
        await page.waitForFunction(
          () => {
            const el = document.querySelector("[x-data='gameCanvas()']",);
            if (!el) { return false; }
            // Alpine's $data is untyped; this predicate only reads the entity count.
            const data = window.Alpine.$data(el as HTMLElement,) as unknown as CanvasComponentData;

            return (data.gameState?.state?.entities?.length ?? 0) > 0;
          },
          undefined,
          { timeout: 20_000, },
        );

        // Rendered, not just loaded: the backing store holds more than one colour.
        const distinctColours = await page.evaluate(() => {
          const canvas = document.querySelector<HTMLCanvasElement>("canvas[data-testid='game-canvas-grid']",);
          if (!canvas || canvas.width === 0) { return 0; }
          const context = canvas.getContext("2d",);
          if (!context) { return 0; }
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height,).data;
          const seen = new Set<number>();
          for (let i = 0; i < pixels.length; i += 4) {
            seen.add((pixels[i]! << 16) | (pixels[i + 1]! << 8) | pixels[i + 2]!,);
          }

          return seen.size;
        },);

        expect(distinctColours,).toBeGreaterThan(1,);

        // Click the token centre using the component's own cell size (the hit test
        // measures from the content box, i.e. inside the 1px border).
        const position = await page.evaluate(() => {
          const root = document.querySelector("[x-data='gameCanvas()']",);
          const canvas = root?.querySelector<HTMLCanvasElement>("canvas[data-testid='game-canvas-grid']",);
          if (!root || !canvas) { throw new Error("canvas component not mounted",); }
          // Alpine's $data is untyped; the component shape is asserted once here.
          const data = window.Alpine.$data(root as HTMLElement,) as unknown as CanvasComponentData;
          const cell = data._cellSize(canvas,);
          const entity = data.gameState?.state.entities[0];
          if (!entity) { throw new Error("no entity in the rendered state",); }
          const style = getComputedStyle(canvas,);
          // eslint-disable-next-line no-restricted-syntax -- computed CSS is unit-suffixed ("1px"); page.evaluate cannot import helpers.
          const borderLeft = Number.parseFloat(style.borderLeftWidth,) || 0;
          // eslint-disable-next-line no-restricted-syntax -- computed CSS is unit-suffixed ("1px"); page.evaluate cannot import helpers.
          const borderTop = Number.parseFloat(style.borderTopWidth,) || 0;

          return { x: borderLeft + (entity.x + 0.5) * cell, y: borderTop + (entity.y + 0.5) * cell, };
        },);

        await page.locator("canvas[data-testid='game-canvas-grid']",).click({ position, },);

        const detail = page.locator("[data-testid='game-canvas-detail']",);
        await detail.waitFor({ state: "visible", timeout: 10_000, },);
        expect(await detail.textContent(),).toContain(`Canvas Hero ${runTag}`,);
      } finally {
        errors.assert();
        errors.detach();
        await page.close();
      }
    },
    60_000,
  );

  test(
    "a map zone anchored to the chat location binds the bare canvas grid",
    async () => {
      const worldId = crypto.randomUUID();
      const locationId = crypto.randomUUID();
      const mapId = crypto.randomUUID();
      const zoneId = crypto.randomUUID();

      await ctx.db
        .insertInto("worlds",)
        .values({
          id: worldId,
          owner_id: SEED.solo.id,
          name: `Canvas World ${runTag}`,
          description: "world for the canvas binding spec",
          publication_status: "published",
        },)
        .execute();

      await ctx.db
        .insertInto("locations",)
        .values({
          id: locationId,
          world_id: worldId,
          name: `Gatehouse ${runTag}`,
          description: "start",
          publication_status: "published",
        },)
        .execute();

      await ctx.db
        .insertInto("world_maps",)
        .values({
          id: mapId,
          world_id: worldId,
          name: `Overworld ${runTag}`,
          map_type: "2d",
          width: 20,
          height: 20,
        },)
        .execute();

      await ctx.db
        .insertInto("map_zones",)
        .values({
          id: zoneId,
          map_id: mapId,
          name: `Gate ${runTag}`,
          x: 2,
          y: 2,
          width: 3,
          height: 3,
          location_id: locationId,
        },)
        .execute();

      const chatId = await seedChat("Canvas binding E2E", {
        world_id: worldId,
        current_location_id: locationId,
      },);

      // A bare grid: the model emits no map binding, the server resolves one.
      await ctx.db
        .insertInto("game_states",)
        .values({
          chat_id: chatId,
          message_id: null,
          location_id: locationId,
          state: JSON.stringify({
            grid: { width: 10, height: 10, },
            entities: [{ id: "hero", name: `Bound Hero ${runTag}`, kind: "pc", x: 3, y: 3, },],
          },),
        },)
        .execute();

      const page = await ctx.openPage();
      const errors = trackPageErrors(page, { allowlist: NOISE_ALLOWLIST, },);

      try {
        await openChat(page, chatId,);

        await page.waitForFunction(
          () => {
            const el = document.querySelector("[x-data='gameCanvas()']",);
            if (!el) { return false; }
            const data = window.Alpine.$data(el as HTMLElement,) as unknown as CanvasComponentData;

            return (data.zones?.length ?? 0) > 0;
          },
          undefined,
          { timeout: 20_000, },
        );

        const zones = await page.evaluate(() => {
          const el = document.querySelector("[x-data='gameCanvas()']",);
          const data = window.Alpine.$data(el as HTMLElement,) as unknown as CanvasComponentData;

          return (data.zones ?? []).map((zone,) => zone.id);
        },);

        expect(zones,).toEqual([zoneId,],);
      } finally {
        errors.assert();
        errors.detach();
        await page.close();
      }
    },
    60_000,
  );

  test(
    "a rendered VN choice card selects the choice through the server",
    async () => {
      const { chatId, choiceId, } = await seedVnChat("VN choice E2E",);

      const page = await ctx.openPage();
      const errors = trackPageErrors(page, { allowlist: NOISE_ALLOWLIST, },);

      try {
        await renderChoiceCard(page, chatId,);

        const card = page.locator(".vn-choice-card",).first();
        expect(await card.textContent(),).toContain(`Ride to the keep ${runTag}`,);

        const selectResponse = page.waitForResponse(
          (response,) =>
            response.request().method() === "POST" &&
            response.url().endsWith(`/vn-choices/${choiceId}/select`,),
          { timeout: 20_000, },
        );

        await card.click();

        expect((await selectResponse).status(),).toBe(200,);

        const choice = await ctx.db
          .selectFrom("vn_choices",)
          .select(["status", "selected_at",],)
          .where("id", "=", choiceId,)
          .executeTakeFirst();

        expect(choice?.status,).toBe("selected",);
        expect(choice?.selected_at,).not.toBeNull();
      } finally {
        errors.assert();
        errors.detach();
        await page.close();
      }
    },
    90_000,
  );

  // BLOCKED on dev: `selectChoice` destructures `{ choice, locationId }` from `data.choice`,
  // which already IS the choice (src/frontend/vn/choice-cards-select.ts:157 vs
  // src/routes/chats/vn-choices.ts:224-228), so it throws before `applyLocationConsequence`
  // runs and no `PUT /chats/:id/location` is ever issued. The body below is the real scenario.
  test(
    "selecting a VN choice changes the chat location through the existing PUT",
    async () => {
      const { chatId, fromLocationId, toLocationId, } = await seedVnChat("VN location E2E",);

      const page = await ctx.openPage();
      const errors = trackPageErrors(page, { allowlist: NOISE_ALLOWLIST, },);

      try {
        await renderChoiceCard(page, chatId,);

        const locationPut = page.waitForResponse(
          (response,) =>
            response.request().method() === "PUT" &&
            response.url().includes(`/api/v1/chats/${chatId}/location`,),
          { timeout: 20_000, },
        );

        await page.locator(".vn-choice-card",).first().click();

        const putResponse = await locationPut;
        expect(putResponse.status(),).toBe(200,);
        expect(putResponse.request().postDataJSON(),).toEqual({ locationId: toLocationId, },);

        const chat = await ctx.db
          .selectFrom("chats",)
          .select("current_location_id",)
          .where("id", "=", chatId,)
          .executeTakeFirst();

        expect(chat?.current_location_id,).not.toBe(fromLocationId,);
        expect(chat?.current_location_id,).toBe(toLocationId,);
      } finally {
        errors.assert();
        errors.detach();
        await page.close();
      }
    },
    90_000,
  );

  test(
    "the turn send gate answers a real pending_choice 409 naming the scene",
    async () => {
      const chatId = await seedChat("Gate E2E", {
        gm_config: JSON.stringify({ vnChoicesEnabled: true, },),
      },);

      await seedMessage(chatId, `gated scene ${runTag}`,);

      // A real, unresolved card: the server gate reads this row, nothing is stubbed.
      const pendingSceneIndex = 3;
      await ctx.db
        .insertInto("vn_choices",)
        .values({
          id: crypto.randomUUID(),
          chat_id: chatId,
          scene_index: pendingSceneIndex,
          label: `Unresolved ${runTag}`,
          description: null,
          consequences: "{}",
          status: "available",
          created_at: new Date().toISOString(),
        },)
        .execute();

      const page = await ctx.openPage();
      const errors = trackPageErrors(page, { allowlist: NOISE_ALLOWLIST, },);

      try {
        await openChat(page, chatId,);

        const content = `blocked send ${runTag}`;
        await page.locator("[data-testid='message-input']",).fill(content,);

        const sendResponse = page.waitForResponse(
          (response,) =>
            response.request().method() === "POST" &&
            response.url().endsWith(`/api/v1/chats/${chatId}/messages`,),
          { timeout: 20_000, },
        );

        await page.click("[data-testid='send-button']",);

        const response = await sendResponse;
        expect(response.status(),).toBe(409,);
        const body: unknown = await response.json();
        expect(reasonOf(body,),).toBe("pending_choice",);
        expect(sceneIndexOf(body,),).toBe(pendingSceneIndex,);

        // The refused send stored nothing.
        const stored = await ctx.db
          .selectFrom("messages",)
          .select("id",)
          .where("chat_id", "=", chatId,)
          .where("content", "=", content,)
          .executeTakeFirst();

        expect(stored,).toBeUndefined();
      } finally {
        errors.assert();
        errors.detach();
        await page.close();
      }
    },
    60_000,
  );

  // BLOCKED on dev: `feFetch` throws on every non-2xx (src/frontend/fe-fetch.ts:155-174), so the
  // composer's 409 branch (src/frontend/alpine/chat-send.ts:326-332) never runs — observed: no
  // `vn:navigate-to-scene` event and a "Network error" toast instead. The body below is the real
  // recovery scenario and starts passing once a non-2xx `Response` reaches the composer.
  test(
    "the composer recovers from a pending_choice 409 with the returned sceneIndex",
    async () => {
      const chatId = await seedChat("Gate recovery E2E", {
        gm_config: JSON.stringify({ vnChoicesEnabled: true, },),
      },);

      await seedMessage(chatId, `gated scene ${runTag}`,);

      const pendingSceneIndex = 3;
      await ctx.db
        .insertInto("vn_choices",)
        .values({
          id: crypto.randomUUID(),
          chat_id: chatId,
          scene_index: pendingSceneIndex,
          label: `Unresolved ${runTag}`,
          description: null,
          consequences: "{}",
          status: "available",
          created_at: new Date().toISOString(),
        },)
        .execute();

      const page = await ctx.openPage();
      const errors = trackPageErrors(page, { allowlist: NOISE_ALLOWLIST, },);

      try {
        await openChat(page, chatId,);

        // Record what the composer dispatches when the gate refuses the send.
        await page.evaluate(() => {
          // The recorder field is this spec's own; globalThis carries it for the listener.
          const recorder = globalThis as NavRecorder;
          const seen: number[] = [];
          recorder.__navSceneIndexes = seen;
          globalThis.addEventListener("vn:navigate-to-scene", (event,) => {
            const detail = (event as CustomEvent<{ sceneIndex?: unknown }>).detail;
            if (typeof detail?.sceneIndex === "number") { seen.push(detail.sceneIndex,); }
          },);
        },);

        await page.locator("[data-testid='message-input']",).fill(`blocked send ${runTag}`,);

        const sendResponse = page.waitForResponse(
          (response,) =>
            response.request().method() === "POST" &&
            response.url().endsWith(`/api/v1/chats/${chatId}/messages`,),
          { timeout: 20_000, },
        );

        await page.click("[data-testid='send-button']",);
        expect((await sendResponse).status(),).toBe(409,);

        await page.waitForFunction(
          (expected,) => {
            // The recorder field is this spec's own; read it back through the same cast.
            const recorder = globalThis as NavRecorder;

            return (recorder.__navSceneIndexes ?? []).includes(expected,);
          },
          pendingSceneIndex,
          { timeout: 15_000, },
        );
      } finally {
        errors.assert();
        errors.detach();
        await page.close();
      }
    },
    60_000,
  );

  test(
    "chat inventory and battle panels open and one action each round-trips",
    async () => {
      const chatId = await seedChat("Panels E2E",);

      const characterId = crypto.randomUUID();
      await ctx.db
        .insertInto("actors",)
        .values({
          id: characterId,
          actor_type: "character",
          display_name: `Panel Character ${runTag}`,
          user_id: SEED.solo.id,
          owner_id: SEED.solo.id,
          agent_type: "ai",
          settings: "{}",
          import_spec: "raw",
        },)
        .execute();

      await ctx.db
        .insertInto("chat_participants",)
        .values({ chat_id: chatId, actor_id: characterId, role_in_chat: "member", },)
        .execute();

      // Battle roster: participants other than the caller that have character_stats.
      await ctx.db
        .insertInto("character_stats",)
        .values({ actor_id: characterId, hp: 20, max_hp: 20, ac: 12, },)
        .execute();

      // One item per possible panel actor (the panel resolves the active character,
      // falling back to the first participant), so the round-trip is actor-agnostic.
      const characterItemId = crypto.randomUUID();
      await ctx.db
        .insertInto("actor_items",)
        .values([
          {
            id: characterItemId,
            actor_id: characterId,
            name: `Panel Blade ${runTag}`,
            description: null,
            item_type: "weapon",
            quantity: 1,
          },
          {
            id: crypto.randomUUID(),
            actor_id: SEED.solo.id,
            name: `Panel Blade ${runTag}`,
            description: null,
            item_type: "weapon",
            quantity: 1,
          },
        ],)
        .execute();

      const page = await ctx.openPage();
      const errors = trackPageErrors(page, { allowlist: NOISE_ALLOWLIST, },);

      try {
        await openChat(page, chatId,);

        // ── Inventory panel ────────────────────────────────────────────────
        await page.click("[data-testid='chat-inventory-toggle']",);
        const itemRow = page.locator(`[data-item-id='${characterItemId}']`,);
        await itemRow.waitFor({ state: "visible", timeout: 20_000, },);

        await page.click(`[data-testid='chat-inventory-select-${characterItemId}']`,);
        const equipResponse = page.waitForResponse(
          (response,) =>
            response.request().method() === "POST" &&
            response.url().includes(`/items/${characterItemId}/equip`,),
          { timeout: 20_000, },
        );

        await page
          .locator("[data-testid='chat-inventory-panel'] button",)
          .filter({ hasText: "Equip", },)
          .first()
          .click();

        expect((await equipResponse).status(),).toBe(200,);

        const equipped = await ctx.db
          .selectFrom("actor_items",)
          .select("equipped",)
          .where("id", "=", characterItemId,)
          .executeTakeFirst();

        expect(equipped?.equipped,).toBe("equipped",);

        // ── Battle panel ───────────────────────────────────────────────────
        await page.locator("[data-testid='message-input']",).fill("/battle start",);
        const startResponse = page.waitForResponse(
          (response,) =>
            response.request().method() === "POST" &&
            response.url().endsWith(`/api/v1/chats/${chatId}/messages`,),
          { timeout: 30_000, },
        );

        await page.click("[data-testid='send-button']",);
        expect((await startResponse).status(),).toBe(200,);

        const battlePanel = page.locator("[data-testid='battle-panel'] .battle-panel-content",);
        await battlePanel.waitFor({ state: "visible", timeout: 30_000, },);

        const endResponse = page.waitForResponse(
          (response,) =>
            response.request().method() === "POST" &&
            response.url().endsWith(`/api/v1/chats/${chatId}/messages`,),
          { timeout: 30_000, },
        );

        await page.locator("[data-battle-action='end']",).click();
        expect((await endResponse).status(),).toBe(200,);

        const battle = await ctx.db
          .selectFrom("battles",)
          .select(["status",],)
          .where("chat_id", "=", chatId,)
          .orderBy("created_at", "desc",)
          .executeTakeFirst();

        expect(battle?.status,).toBe("abandoned",);
      } finally {
        errors.assert();
        errors.detach();
        await page.close();
      }
    },
    120_000,
  );
});
