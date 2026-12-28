// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { createLogger, } from "../../logger";
import { WorldRouteError, worldRouteErrorResponse, } from "./route-errors";

// worldRouteErrorResponse logs unexpected failures through the global logger.
createLogger({ level: "error", },);

describe("WorldRouteError", () => {
  test("constructor sets name, message, code, and is an Error", () => {
    const err = new WorldRouteError("not_found", "World missing",);
    expect(err,).toBeInstanceOf(Error,);
    expect(err,).toBeInstanceOf(WorldRouteError,);
    expect(err.name,).toBe("WorldRouteError",);
    expect(err.code,).toBe("not_found",);
    expect(err.message,).toBe("World missing",);
  });
});

describe("worldRouteErrorResponse", () => {
  test("maps a not_found WorldRouteError to 404 with its static message", async () => {
    const res = worldRouteErrorResponse(new WorldRouteError("not_found", "Location not found",), "op",);
    expect(res.status,).toBe(404,);
    const body = await res.json() as { error: string; code: string };
    expect(body.error,).toBe("Location not found",);
    expect(body.code,).toBe("NOT_FOUND",);
  });

  test("maps an invalid WorldRouteError to 400 with its static message", async () => {
    const res = worldRouteErrorResponse(new WorldRouteError("invalid", "Location does not belong",), "op",);
    expect(res.status,).toBe(400,);
    const body = await res.json() as { error: string; code: string };
    expect(body.error,).toBe("Location does not belong",);
    expect(body.code,).toBe("BAD_REQUEST",);
  });

  test("hides unexpected driver text behind a static 500", async () => {
    const res = worldRouteErrorResponse(new Error("SQLITE_ERROR: no such table: worlds",), "Failed to load",);
    expect(res.status,).toBe(500,);
    const body = await res.json() as { error: string; code: string };
    expect(body.error,).toBe("Internal server error",);
    expect(body.code,).toBe("SERVER_ERROR",);
    const serialized = JSON.stringify(body,);
    expect(serialized,).not.toContain("SQLITE_ERROR",);
    expect(serialized,).not.toContain("no such table",);
  });
});
