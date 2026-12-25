// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { loadBattlePanelPayload, } from "../../assistant/commands/battle-utils";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { BATTLE_PROSE_BUDGET, buildCombatant, getBattle, persistBattleProse, } from "../../rpg/service/battles";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertBattles,
  insertChats,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { battleReadRoutes, } from "./read";

describe("GET /api/battle/:id", () => {
  let db: Kysely<DB>;
  const OWNER_ID = crypto.randomUUID();
  const OTHER_ID = crypto.randomUUID();
  const CHAT_ID = crypto.randomUUID();
  const BATTLE_ID = crypto.randomUUID();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await insertUsers(db, "battle-owner", "Owner", { id: OWNER_ID, } as never,);
    await insertUsers(db, "battle-other", "Other", { id: OTHER_ID, } as never,);
    await insertChats(db, "Battle Chat", OWNER_ID, { id: CHAT_ID, } as never,);
    const stats = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, };
    const combatants = [
      buildCombatant("hero", "Hero", stats, 1, 10, 12, false,),
      buildCombatant("orc", "Orc", stats, 1, 0, 12, true,),
    ];

    await insertBattles(db, CHAT_ID, OWNER_ID, {
      id: BATTLE_ID,
      status: "completed",
      round: 3,
      combatants: JSON.stringify(combatants,),
      log: "[]",
      ended_at: new Date().toISOString(),
    },);

    await persistBattleProse({ database: db, }, BATTLE_ID, "  The orc falls; the party holds the field.  ",);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  function makeApp(userId: string | undefined,): Elysia {
    return new Elysia({ name: "test-battle-read", },)
      .derive({ as: "scoped", }, () => ({ userId, userRole: "user", }),)
      .use(battleReadRoutes({ database: db, config: {} as never, },),) as never;
  }

  test("loads the terminal panel payload directly for a persisted battle", async () => {
    const battle = await getBattle({ database: db, }, BATTLE_ID,);
    expect(battle,).not.toBeNull();
    const payload = await loadBattlePanelPayload(db, battle!,);
    expect(payload.summary?.winner,).toBe("player",);
  });

  test("returns the persisted battle payload and deterministic summary", async () => {
    const res = await makeApp(OWNER_ID,).handle(
      new Request(`http://localhost/api/battle/${BATTLE_ID}`,),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      battleId: string;
      battle: { id: string; status: string; combatants: unknown[] };
      summary: { winner: string; rounds: number; lines: string[]; prose?: string };
    };

    expect(body.battleId,).toBe(BATTLE_ID,);
    expect(body.battle.id,).toBe(BATTLE_ID,);
    expect(body.battle.status,).toBe("completed",);
    expect(body.battle.combatants,).toHaveLength(2,);
    expect(body.summary.winner,).toBe("player",);
    expect(body.summary.rounds,).toBe(3,);
    expect(body.summary.lines[0],).toContain("party win",);
    expect(body.summary.prose,).toBe("The orc falls; the party holds the field.",);
  });

  test("hides another user's battle as 404", async () => {
    const res = await makeApp(OTHER_ID,).handle(
      new Request(`http://localhost/api/battle/${BATTLE_ID}`,),
    );

    expect(res.status,).toBe(404,);
  });

  test("returns 404 for an unknown battle", async () => {
    const res = await makeApp(OWNER_ID,).handle(
      new Request(`http://localhost/api/battle/${crypto.randomUUID()}`,),
    );

    expect(res.status,).toBe(404,);
  });

  test("persists bounded prose and serves it back on read", async () => {
    const id = await insertBattles(db, CHAT_ID, OWNER_ID, { status: "completed", },);
    await persistBattleProse({ database: db, }, id, "x".repeat(BATTLE_PROSE_BUDGET.maxProseChars + 40,),);

    const battle = await getBattle({ database: db, }, id,);
    expect(battle?.prose?.length,).toBe(BATTLE_PROSE_BUDGET.maxProseChars,);
    const payload = await loadBattlePanelPayload(db, battle!,);
    expect(payload.summary?.prose,).toBe(battle!.prose ?? undefined,);
  });

  test("ignores empty prose", async () => {
    const id = await insertBattles(db, CHAT_ID, OWNER_ID, { status: "completed", },);
    await persistBattleProse({ database: db, }, id, "   \n",);
    expect((await getBattle({ database: db, }, id,))?.prose,).toBeNull();
  });
});
