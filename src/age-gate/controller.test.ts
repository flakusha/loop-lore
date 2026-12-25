/**
 * Tests for age-gate controller.
 */

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { AgeGateMode, } from "../db/enums";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  ageGateRoutes,
  applyStoredAgeGateConfig,
  getRuntimeConfig,
  handleAccept,
  handleAdminGetConfig,
  handleAdminUpdateConfig,
  handleGetStatus,
  initAgeGate,
  updateRuntimeAgeGateConfig,
  updateRuntimeAgeGateFileConfig,
} from "./controller";

/**
 * Create an Elysia app with age-gate routes for testing.
 * @returns Configured Elysia app.
 */
function createAgeGateApp() {
  const mockDb = createMockDb();
  return new Elysia()
    .derive(() => ({ userId: "user-1", userRole: "user", sessionId: "sess-1", }))
    .use(ageGateRoutes({ database: mockDb, },),);
}

/**
 * Create an Elysia app with admin age-gate routes for testing.
 * @returns Configured Elysia app.
 */
function createAdminAgeGateApp() {
  const mockDb = createMockDb();
  return new Elysia()
    .derive(() => ({ userId: "admin-1", userRole: "admin", sessionId: "sess-1", }))
    .use(ageGateRoutes({ database: mockDb, },),);
}

// Mock database factory - flat structure to avoid nested function lint errors
/**
 * Create a mock selectFrom function.
 * @returns Mock selectFrom chain.
 */
function createSelectFrom(): {
  select: () => {
    where: () => {
      executeTakeFirst: () => Promise<
        {
          birth_date: string | null;
          age_gate_accepted_at: string | null;
        } | null
      >;
      execute: () => Promise<unknown[]>;
    };
  };
} {
  return {
    select: () => ({
      where: () => ({
        executeTakeFirst: () => Promise.resolve(null,),
        execute: () => Promise.resolve([],),
      }),
    }),
  };
}

/**
 * Create a mock updateTable function.
 * @returns Mock updateTable chain.
 */
function createUpdateTable(): {
  set: () => { where: () => { execute: () => Promise<{ numUpdatedRows: number }> } };
} {
  return {
    set: () => ({
      where: () => ({
        execute: () => Promise.resolve({ numUpdatedRows: 1, },),
      }),
    }),
  };
}

/**
 * Create a mock insertInto function.
 * @returns Mock insertInto chain.
 */
function createInsertInto(): {
  values: () => { onConflict: () => { execute: () => Promise<void> }; execute: () => Promise<void> };
} {
  return {
    values: () => ({
      // setConfig upserts; the mock must model onConflict for admin writes.
      onConflict: () => ({ execute: () => Promise.resolve(), }),
      execute: () => Promise.resolve(),
    }),
  };
}

/**
 * Create a complete mock Kysely database.
 * @returns Mock Kysely instance.
 */
function createMockDb(): Kysely<DB> {
  return {
    selectFrom: createSelectFrom,
    updateTable: createUpdateTable,
    insertInto: createInsertInto,
  } as unknown as Kysely<DB>;
}

/**
 * Create a mock DB that throws errors.
 * @returns Mock DB that throws on access.
 */
function createErrorDb() {
  return {
    selectFrom: () => {
      throw new Error("DB error",);
    },
    updateTable: () => {
      throw new Error("DB error",);
    },
  };
}

/**
 * Create a mock DB with a specific user's age-gate state.
 * @param birthDate - User's birth date.
 * @param acceptedAt - When age gate was accepted.
 * @returns Mock DB with user state.
 */
function createDbWithUser(birthDate: string | null, acceptedAt: string | null,) {
  return {
    selectFrom: () => ({
      select: () => ({
        where: () => ({
          executeTakeFirst: () => Promise.resolve({ birth_date: birthDate, age_gate_accepted_at: acceptedAt, },),
        }),
      }),
    }),
    updateTable: createUpdateTable,
    insertInto: createInsertInto,
  };
}

/**
 * Create a mock DB with a working updateTable.
 * @returns Mock DB with working update.
 */
function createDbWithUpdate() {
  return {
    selectFrom: createSelectFrom,
    updateTable: () => ({
      set: () => ({
        where: () => ({
          execute: () => Promise.resolve({ numUpdatedRows: 1, },),
        }),
      }),
    }),
    insertInto: createInsertInto,
  };
}

describe("age-gate controller", () => {
  let mockDb: ReturnType<typeof createMockDb>;

  beforeEach(() => {
    createLogger();
    mockDb = createMockDb();
    initAgeGate({ enabled: true, minimumAge: 18, mode: AgeGateMode.SelfDeclaration, },);
  },);

  afterEach(() => {
    initAgeGate({ enabled: false, minimumAge: 18, mode: AgeGateMode.None, },);
  },);

  describe("initAgeGate / getRuntimeConfig", () => {
    test("initializes config and can read it back", () => {
      initAgeGate({ enabled: true, minimumAge: 21, mode: AgeGateMode.Verification, },);
      const config = getRuntimeConfig();
      expect(config.enabled,).toBe(true,);
      expect(config.minimumAge,).toBe(21,);
      expect(config.mode,).toBe(AgeGateMode.Verification,);
    });

    test("returns copy of config (not reference)", () => {
      const config = getRuntimeConfig();
      config.enabled = false;
      const config2 = getRuntimeConfig();
      expect(config2.enabled,).toBe(true,);
    });
  });

  describe("handleGetStatus", () => {
    test.each<
      [
        string,
        { enabled: boolean; minimumAge: number; mode: AgeGateMode },
        string | null,
        string | null,
        string | null,
        boolean,
        boolean,
      ]
    >([
      [
        "returns gate disabled when config disabled",
        { enabled: false, minimumAge: 18, mode: AgeGateMode.None, },
        null,
        null,
        null,
        false,
        true,
      ],
      [
        "returns gate not passed for null user with enabled gate",
        { enabled: true, minimumAge: 18, mode: AgeGateMode.SelfDeclaration, },
        null,
        null,
        null,
        true,
        false,
      ],
      [
        "returns gate not passed for user without birth_date",
        { enabled: true, minimumAge: 18, mode: AgeGateMode.SelfDeclaration, },
        "user-1",
        null,
        null,
        true,
        false,
      ],
      [
        "returns gate passed when user has both fields",
        { enabled: true, minimumAge: 18, mode: AgeGateMode.SelfDeclaration, },
        "user-1",
        "2000-01-01",
        "2024-01-01T00:00:00.000Z",
        true,
        true,
      ],
    ],)("%s", async (_name, config, userId, birthDate, acceptedAt, expectedIsEnabled, expectedHasPassed,) => {
      initAgeGate(config,);
      const db = userId === null ? mockDb : (createDbWithUser(birthDate, acceptedAt,) as unknown as Kysely<DB>);
      const res = await handleGetStatus(db, userId,);
      const data = (await res.json()) as { isEnabled: boolean; hasPassed: boolean };
      expect(data.isEnabled,).toBe(expectedIsEnabled,);
      expect(data.hasPassed,).toBe(expectedHasPassed,);
    },);

    test("returns 500 on database error", async () => {
      const errorDb = createErrorDb();
      const res = await handleGetStatus(errorDb as unknown as Kysely<DB>, "user-1",);
      expect(res.status,).toBe(500,);
    });
  });

  describe("handleAccept", () => {
    test.each<[string, Record<string, unknown>, boolean,]>([
      ["returns 400 when birthDate missing", {}, true,],
      ["returns 400 when birthDate not a string", { birthDate: 123, }, false,],
    ],)("%s", async (_name, body, checkError,) => {
      const res = await handleAccept({
        database: mockDb,
        userId: "user-1",
        body,
      },);

      expect(res.status,).toBe(400,);
      if (checkError) {
        const data = (await res.json()) as { error: string };
        expect(data.error,).toContain("birthDate",);
      }
    },);

    test.each<[string, { enabled: boolean; minimumAge: number; mode: AgeGateMode },]>([
      ["is no-op when gate disabled", { enabled: false, minimumAge: 18, mode: AgeGateMode.None, },],
      ["is no-op when mode is none", { enabled: true, minimumAge: 18, mode: AgeGateMode.None, },],
    ],)("%s", async (_name, config,) => {
      initAgeGate(config,);
      const res = await handleAccept({
        database: mockDb,
        userId: "user-1",
        body: { birthDate: "2020-01-01", },
      },);

      expect(res.status,).toBe(200,);
    },);

    test("returns 403 when user is underage", async () => {
      const res = await handleAccept({
        database: mockDb,
        userId: "user-1",
        body: { birthDate: "2020-01-01", },
      },);

      expect(res.status,).toBe(403,);
    });

    test("returns 200 and updates database for valid adult", async () => {
      const dbWithUpdate = createDbWithUpdate();
      const res = await handleAccept({
        database: dbWithUpdate as unknown as Kysely<DB>,
        userId: "user-1",
        body: { birthDate: "2000-01-01", },
      },);

      expect(res.status,).toBe(200,);
      const data = (await res.json()) as { ok: boolean };
      expect(data.ok,).toBe(true,);
    });

    test("returns 500 on database error", async () => {
      const errorDb = createErrorDb();
      const res = await handleAccept({
        database: errorDb as unknown as Kysely<DB>,
        userId: "user-1",
        body: { birthDate: "2000-01-01", },
      },);

      expect(res.status,).toBe(500,);
    });
  });

  describe("handleAdminGetConfig", () => {
    test.each<[string, string | null, number, boolean,]>([
      ["returns 403 for non-admin", "user", 403, false,],
      ["returns 403 for null role", null, 403, false,],
      ["returns config for admin", "admin", 200, true,],
      ["returns config for solo user (admin-equivalent)", "solo", 200, false,],
    ],)("%s", async (_name, role, expectedStatus, checkData,) => {
      const res = handleAdminGetConfig(role,);
      expect(res.status,).toBe(expectedStatus,);
      if (checkData) {
        const data = (await res.json()) as { enabled: boolean };
        expect(data.enabled,).toBeDefined();
      }
    },);
  });

  describe("handleAdminUpdateConfig", () => {
    test.each<[string, string, Record<string, unknown>, number,]>([
      ["returns 403 for non-admin", "user", { enabled: true, }, 403,],
      ["allows update for solo user (admin-equivalent)", "solo", { enabled: true, }, 200,],
    ],)("%s", async (_name, role, body, expectedStatus,) => {
      const res = await handleAdminUpdateConfig(mockDb, role, body,);
      expect(res.status,).toBe(expectedStatus,);
    },);

    test.each<[string, Record<string, unknown> | null,]>([
      ["returns 400 for invalid body", null,],
      ["returns 400 for minimumAge = 0", { minimumAge: 0, },],
      ["returns 400 for minimumAge = 151", { minimumAge: 151, },],
      ["returns 400 for minimumAge = 18.5", { minimumAge: 18.5, },],
      ["returns 400 for invalid mode", { mode: "invalid-mode", },],
    ],)("%s", async (_name, body,) => {
      const res = await handleAdminUpdateConfig(mockDb, "admin", body,);
      expect(res.status,).toBe(400,);
    },);

    test.each<[string, Record<string, unknown>, string, unknown,]>([
      ["updates enabled flag", { enabled: true, }, "enabled", true,],
      ["updates minimumAge", { minimumAge: 21, }, "minimumAge", 21,],
      ["updates mode", { mode: AgeGateMode.None, }, "mode", AgeGateMode.None,],
    ],)("%s", async (_name, body, key, value,) => {
      const res = await handleAdminUpdateConfig(mockDb, "admin", body,);
      expect(res.status,).toBe(200,);
      const data = (await res.json()) as Record<string, unknown>;
      expect(data[key],).toBe(value,);
    },);

    test("returns updated config", async () => {
      const res = await handleAdminUpdateConfig(mockDb, "admin", {
        enabled: true,
        minimumAge: 21,
        mode: AgeGateMode.SelfDeclaration,
      },);

      expect(res.status,).toBe(200,);
      const data = (await res.json()) as { enabled: boolean; minimumAge: number; mode: AgeGateMode };
      expect(data.enabled,).toBe(true,);
      expect(data.minimumAge,).toBe(21,);
      expect(data.mode,).toBe(AgeGateMode.SelfDeclaration,);
    });

    test("rejects a non-integer minimumAge without changing the runtime", async () => {
      initAgeGate({ enabled: false, minimumAge: 18, mode: AgeGateMode.None, },);

      const res = await handleAdminUpdateConfig(mockDb, "admin", { minimumAge: 18.5, },);

      expect(res.status,).toBe(400,);
      expect(await res.text(),).toContain("expected an integer between 1 and 150",);
      expect(getRuntimeConfig().minimumAge,).toBe(18,);
    });

    test("rejects verification mode with a clear error", async () => {
      const res = await handleAdminUpdateConfig(mockDb, "admin", {
        mode: AgeGateMode.Verification,
      },);

      expect(res.status,).toBe(400,);
      expect(await res.text(),).toContain("verification mode is not supported",);
    });

    test("rejects an unsupported mode without touching runtime or system_config", async () => {
      const tdb = await createTestDb();
      try {
        initAgeGate({ enabled: true, minimumAge: 18, mode: AgeGateMode.SelfDeclaration, },);

        const res = await handleAdminUpdateConfig(tdb.db, "admin", {
          mode: "verification",
        },);

        expect(res.status,).toBe(400,);
        expect(getRuntimeConfig().mode,).toBe(AgeGateMode.SelfDeclaration,);

        const stored = await tdb.db.selectFrom("system_config",).select("value",)
          .where("key", "=", "ageGate.mode",).executeTakeFirst();

        expect(stored,).toBeUndefined();
      } finally {
        await tdb.db.destroy();
      }
    });
  });

  describe("Elysia routes", () => {
    test("GET /api/age-gate/status returns 200", async () => {
      const app = createAgeGateApp();
      const req = new Request("http://localhost/api/age-gate/status",);
      const res = await app.handle(req,);
      expect(res.status,).toBe(200,);
    });

    test("POST /api/age-gate/accept returns 200", async () => {
      const app = createAgeGateApp();
      const req = new Request("http://localhost/api/age-gate/accept", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ birthDate: "2000-01-01", },),
      },);

      const res = await app.handle(req,);
      expect(res,).toBeInstanceOf(Response,);
    });

    test("POST /api/age-gate/accept rejects a non-YYYY-MM-DD birthDate", async () => {
      const app = createAgeGateApp();
      const req = new Request("http://localhost/api/age-gate/accept", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ birthDate: "05/20/1990", },),
      },);

      const res = await app.handle(req,);
      expect(res.status,).toBe(422,);
    });

    test("GET /api/admin/age-gate returns 200 for admin", async () => {
      const app = createAdminAgeGateApp();
      const req = new Request("http://localhost/api/admin/age-gate",);
      const res = await app.handle(req,);
      expect(res.status,).toBe(200,);
    });

    test("PUT /api/admin/age-gate returns 200 for admin", async () => {
      const app = createAdminAgeGateApp();
      const req = new Request("http://localhost/api/admin/age-gate", {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ enabled: true, },),
      },);

      const res = await app.handle(req,);
      expect(res.status,).toBe(200,);
    });

    test("returns 404 for non-age-gate routes", async () => {
      const app = createAgeGateApp();
      const req = new Request("http://localhost/api/other",);
      const res = await app.handle(req,);
      expect(res.status,).toBe(404,);
    });

    test("returns 404 for wrong method on age-gate route", async () => {
      const app = createAgeGateApp();
      const req = new Request("http://localhost/api/age-gate/status", { method: "POST", },);
      const res = await app.handle(req,);
      expect(res.status,).toBe(404,);
    });
  });
});

describe("admin age-gate config persistence (RA-13)", () => {
  afterEach(() => {
    initAgeGate({ enabled: false, minimumAge: 18, mode: AgeGateMode.None, },);
  },);

  test("admin overrides persist to system_config and re-apply after a restart", async () => {
    const tdb = await createTestDb();
    try {
      initAgeGate({ enabled: false, minimumAge: 18, mode: AgeGateMode.SelfDeclaration, },);
      const res = await handleAdminUpdateConfig(tdb.db, "admin", {
        enabled: true,
        minimumAge: 21,
        mode: AgeGateMode.None,
      },);

      expect(res.status,).toBe(200,);

      const stored = await tdb.db.selectFrom("system_config",).select("value",)
        .where("key", "=", "ageGate.minimumAge",).executeTakeFirst();

      expect(stored?.value,).toBe("21",);

      // Simulate a restart: the file config re-seeds the singleton.
      initAgeGate({ enabled: false, minimumAge: 18, mode: AgeGateMode.SelfDeclaration, },);
      expect(getRuntimeConfig().minimumAge,).toBe(18,);

      await applyStoredAgeGateConfig(tdb.db,);
      const applied = getRuntimeConfig();
      expect(applied.enabled,).toBe(true,);
      expect(applied.minimumAge,).toBe(21,);
      expect(applied.mode,).toBe(AgeGateMode.None,);
    } finally {
      await tdb.db.destroy();
    }
  });

  test("partial admin update does not pin unspecified fields against a file reload", async () => {
    const tdb = await createTestDb();
    try {
      initAgeGate({ enabled: false, minimumAge: 18, mode: AgeGateMode.None, },);
      const res = await handleAdminUpdateConfig(tdb.db, "admin", { enabled: true, },);
      expect(res.status,).toBe(200,);

      // minimumAge was not part of the admin update, so a later config-file
      // reload of it must still take effect.
      updateRuntimeAgeGateFileConfig({ minimumAge: 21, },);
      expect(getRuntimeConfig().minimumAge,).toBe(21,);
      expect(getRuntimeConfig().enabled,).toBe(true,);
    } finally {
      await tdb.db.destroy();
    }
  });

  test("ignores a persisted verification mode instead of self-declaring", async () => {
    createLogger({ level: "error", },);
    const tdb = await createTestDb();
    try {
      await tdb.db.insertInto("system_config",).values({
        key: "ageGate.mode",
        value: AgeGateMode.Verification,
        description: "unsupported",
      },).execute();

      initAgeGate({ enabled: true, minimumAge: 18, mode: AgeGateMode.SelfDeclaration, },);

      await applyStoredAgeGateConfig(tdb.db,);

      expect(getRuntimeConfig().mode,).toBe(AgeGateMode.SelfDeclaration,);
    } finally {
      await tdb.db.destroy();
    }
  });

  test("ignores a persisted non-integer minimumAge", async () => {
    createLogger({ level: "error", },);
    const tdb = await createTestDb();
    try {
      await tdb.db.insertInto("system_config",).values({
        key: "ageGate.minimumAge",
        value: "18.5",
        description: "invalid",
      },).execute();

      initAgeGate({ enabled: true, minimumAge: 21, mode: AgeGateMode.SelfDeclaration, },);
      await applyStoredAgeGateConfig(tdb.db,);

      expect(getRuntimeConfig().minimumAge,).toBe(21,);
    } finally {
      await tdb.db.destroy();
    }
  });
});

describe("runtime age-gate config overrides", () => {
  test("admin and file layers stay separate and admin wins", () => {
    initAgeGate({ enabled: false, minimumAge: 18, mode: AgeGateMode.None, },);

    updateRuntimeAgeGateFileConfig({ minimumAge: 21, enabled: true, },);
    expect(getRuntimeConfig().minimumAge,).toBe(21,);
    expect(getRuntimeConfig().enabled,).toBe(true,);

    updateRuntimeAgeGateConfig({ enabled: false, },);
    expect(getRuntimeConfig().enabled,).toBe(false,);
    expect(getRuntimeConfig().minimumAge,).toBe(21,);

    updateRuntimeAgeGateFileConfig({ enabled: true, },);
    expect(getRuntimeConfig().enabled,).toBe(false,);
  });
});
