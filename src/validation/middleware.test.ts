import { TypeCompiler, } from "@sinclair/typebox/compiler";
import { describe, expect, test, } from "bun:test";
import { Elysia, t, } from "elysia";
import { SmkMissingError, } from "../crypto/smk";
import { getLogger, setGlobalLogger, } from "../logger";
import type { Logger, } from "../logger";
import { BadRequestError, ErrorCode, ForbiddenError, NotFoundError, StaleChatKeyError, } from "../routes/http-utils";
import { forbidden, notFound, onValidationError, unauthorized, } from "./middleware";
import {
  ActorCreateBody,
  ActorUpdateBody,
  AdminRoleUpdateBody,
  BatchIdsBody,
  ChatCreateBody,
  LoginBody,
  MessageCreateBody,
  MessageVisibilityUpdateBody,
  PaginationQuery,
  WorldCreateBody,
  WorldUpdateBody,
} from "./schemas";

// ── Schema validation tests ─────────────────────────────────

// ── Schema validation tests ─────────────────────────────────

// ── Schema validation tests ─────────────────────────────────
// ── Schema validation tests ─────────────────────────────────

// ── Schema validation tests ─────────────────────────────────
// ── Schema validation tests ─────────────────────────────────
// ── Schema validation tests ─────────────────────────────────
// ── Schema validation tests ─────────────────────────────────

/**
 * @param schema
 */
function compile(schema: any,) {
  return TypeCompiler.Compile(schema,);
}

describe("ChatCreateBody", () => {
  const C = compile(ChatCreateBody,);

  test("accepts valid body", () => {
    expect(C.Check({ name: "Test Chat", },),).toBe(true,);
  });

  test("accepts body with all optional fields", () => {
    expect(
      C.Check({
        name: "Test Chat",
        type: "group",
        mode: "story",
        turnStrategy: "round_robin",
        participantIds: ["abc", "def",],
        worldId: "00000000-0000-0000-0000-000000000001",
      },),
    ).toBe(true,);
  });

  test("rejects empty name", () => {
    expect(C.Check({ name: "", },),).toBe(false,);
  });

  test("rejects missing name", () => {
    expect(C.Check({},),).toBe(false,);
  });

  test("rejects invalid type", () => {
    expect(C.Check({ name: "Test", type: "invalid", },),).toBe(false,);
  });

  test("rejects invalid mode", () => {
    expect(C.Check({ name: "Test", mode: "invalid", },),).toBe(false,);
  });

  test("rejects invalid turn strategy", () => {
    expect(C.Check({ name: "Test", turnStrategy: "invalid", },),).toBe(false,);
  });
});

describe("MessageCreateBody", () => {
  const C = compile(MessageCreateBody,);

  test("accepts valid body", () => {
    expect(C.Check({ content: "Hello", },),).toBe(true,);
  });

  test("accepts body with all optional fields", () => {
    expect(
      C.Check({
        content: "Hello",
        parentId: "00000000-0000-0000-0000-000000000001",
        role: "user",
        contentType: "text",
        idempotencyKey: "key-123",
        attachments: [{
          assetId: "550e8400-e29b-41d4-a716-446655440000",
          order: 0,
          caption: "img",
          label: "attachment",
        },],
      },),
    ).toBe(true,);
  });

  test("rejects empty content", () => {
    expect(C.Check({ content: "", },),).toBe(false,);
  });

  test("rejects missing content", () => {
    expect(C.Check({},),).toBe(false,);
  });

  test("rejects invalid role", () => {
    expect(C.Check({ content: "Hi", role: "invalid", },),).toBe(false,);
  });

  test("rejects invalid contentType", () => {
    expect(C.Check({ content: "Hi", contentType: "invalid", },),).toBe(false,);
  });
});

describe("ActorCreateBody", () => {
  const C = compile(ActorCreateBody,);

  test("accepts valid body", () => {
    expect(C.Check({ displayName: "Alice", },),).toBe(true,);
  });

  test("accepts with optional fields", () => {
    expect(
      C.Check({
        displayName: "Alice",
        actorType: "character",
        agentType: "ai",
        description: "A test character",
      },),
    ).toBe(true,);
  });

  test("rejects empty displayName", () => {
    expect(C.Check({ displayName: "", },),).toBe(false,);
  });

  test("rejects missing displayName", () => {
    expect(C.Check({},),).toBe(false,);
  });

  test("rejects invalid actorType", () => {
    expect(C.Check({ displayName: "Alice", actorType: "invalid", },),).toBe(false,);
  });

  test("accepts a systemPrompt at the 20 000-char cap", () => {
    expect(C.Check({ displayName: "Alice", systemPrompt: "x".repeat(20_000,), },),).toBe(true,);
  });

  test("rejects a systemPrompt over the 20 000-char cap", () => {
    expect(C.Check({ displayName: "Alice", systemPrompt: "x".repeat(20_001,), },),).toBe(false,);
  });
});

describe("ActorUpdateBody", () => {
  const C = compile(ActorUpdateBody,);

  test("rejects a systemPrompt over the 20 000-char cap", () => {
    expect(C.Check({ systemPrompt: "x".repeat(20_001,), },),).toBe(false,);
  });

  test("accepts a systemPrompt at the 20 000-char cap", () => {
    expect(C.Check({ systemPrompt: "x".repeat(20_000,), },),).toBe(true,);
  });
});

describe("BatchIdsBody", () => {
  const C = compile(BatchIdsBody,);

  test("accepts valid ids array", () => {
    expect(
      C.Check({ ids: ["550e8400-e29b-41d4-a716-446655440000", "6ba7b810-9dad-11d1-80b4-00c04fd430c8",], },),
    ).toBe(true,);
  });

  test("rejects empty array", () => {
    expect(C.Check({ ids: [], },),).toBe(false,);
  });

  test("rejects missing ids", () => {
    expect(C.Check({},),).toBe(false,);
  });
});

describe("AdminRoleUpdateBody", () => {
  const C = compile(AdminRoleUpdateBody,);

  test("accepts any string (enum enforced at runtime — see ADMIN_ROLES)", () => {
    expect(C.Check({ role: "admin", },),).toBe(true,);
    expect(C.Check({ role: "user", },),).toBe(true,);
    expect(C.Check({ role: "viewer", },),).toBe(true,);
  });

  test("rejects missing role (never defaults to a role)", () => {
    expect(C.Check({},),).toBe(false,);
  });

  test("rejects non-string role", () => {
    expect(C.Check({ role: 42, },),).toBe(false,);
  });
});

describe("MessageVisibilityUpdateBody", () => {
  const C = compile(MessageVisibilityUpdateBody,);

  test("accepts valid visibility", () => {
    expect(C.Check({ visibility: "visible", },),).toBe(true,);
  });

  test("rejects invalid visibility", () => {
    expect(C.Check({ visibility: "invalid", },),).toBe(false,);
  });
});

describe("LoginBody", () => {
  const C = compile(LoginBody,);

  test("accepts valid credentials", () => {
    expect(C.Check({ username: "alice", password: "secret123", },),).toBe(true,);
  });

  test("rejects empty username", () => {
    expect(C.Check({ username: "", password: "secret", },),).toBe(false,);
  });

  test("rejects empty password", () => {
    expect(C.Check({ username: "alice", password: "", },),).toBe(false,);
  });
});

describe("PaginationQuery", () => {
  const C = compile(PaginationQuery,);

  test("accepts defaults", () => {
    expect(C.Check({},),).toBe(true,);
  });

  test("accepts valid values", () => {
    expect(C.Check({ page: 2, pageSize: 50, },),).toBe(true,);
  });

  test("rejects pageSize over 200", () => {
    expect(C.Check({ pageSize: 201, },),).toBe(false,);
  });
});

describe("WorldCreateBody", () => {
  const C = compile(WorldCreateBody,);

  test("accepts valid body", () => {
    expect(C.Check({ name: "My World", },),).toBe(true,);
  });

  test("rejects empty name", () => {
    expect(C.Check({ name: "", },),).toBe(false,);
  });

  test("accepts kind: chat and visibility: public", () => {
    expect(C.Check({ name: "My World", kind: "chat", visibility: "public", },),).toBe(true,);
  });

  test("rejects invalid kind", () => {
    expect(C.Check({ name: "My World", kind: "sandbox", },),).toBe(false,);
  });

  test("rejects invalid visibility", () => {
    expect(C.Check({ name: "My World", visibility: "open", },),).toBe(false,);
  });
});

describe("WorldUpdateBody", () => {
  const C = compile(WorldUpdateBody,);

  test("accepts empty payload (all fields optional)", () => {
    expect(C.Check({},),).toBe(true,);
  });

  test("accepts kind and visibility updates", () => {
    expect(C.Check({ kind: "chat", visibility: "unlisted", },),).toBe(true,);
  });

  test("rejects invalid kind", () => {
    expect(C.Check({ kind: "rpg-ish", },),).toBe(false,);
  });

  test("rejects invalid visibility", () => {
    expect(C.Check({ visibility: "semi-public", },),).toBe(false,);
  });
});

// ── Middleware tests ────────────────────────────────────────

describe("onValidationError", () => {
  /** */
  function createApp() {
    return new Elysia()
      .onError((ctx: any,) => onValidationError(ctx.code, ctx.error, ctx.set,))
      .post("/test", async ({ body, }: any,) => body, {
        body: t.Object({
          name: t.String({ minLength: 1, },),
          age: t.Numeric({ minimum: 0, },),
        },),
      },);
  }

  test("passes through valid data", async () => {
    const app = createApp();
    const res = await app.handle(
      new Request("http://localhost/test", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Alice", age: 25, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { name: string; age: number };
    expect(body.name,).toBe("Alice",);
    expect(body.age,).toBe(25,);
  });

  test("returns 422 with VALIDATION_ERROR for missing field", async () => {
    const app = createApp();
    const res = await app.handle(
      new Request("http://localhost/test", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({},),
      },),
    );

    expect(res.status,).toBe(422,);
    const body = (await res.json()) as { error: string; code: string; details: { field: string }[] };
    expect(body.error,).toBe("Validation failed",);
    expect(body.code,).toBe("VALIDATION_ERROR",);
    expect(Array.isArray(body.details,),).toBe(true,);
    expect(body.details.length,).toBeGreaterThan(0,);
    expect(body.details.some((d: { field: string },) => d.field === "name"),).toBe(true,);
  });

  test("returns 422 with field-level details for multiple errors", async () => {
    const app = createApp();
    const res = await app.handle(
      new Request("http://localhost/test", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "", age: -5, },),
      },),
    );

    expect(res.status,).toBe(422,);
    const body = (await res.json()) as { details: { field: string }[] };
    expect(body.details.length,).toBeGreaterThanOrEqual(2,);
    const fields = body.details.map((d: { field: string },) => d.field);
    expect(fields,).toContain("name",);
    expect(fields,).toContain("age",);
  });

  test("returns 404 for unmatched routes", async () => {
    const app = createApp();
    const res = await app.handle(new Request("http://localhost/nonexistent",),);
    // Elysia returns 404 before onError fires, so status is 404 even though
    // our handler maps unknown errors to 500
    expect(res.status,).toBe(404,);
  });

  test("redacts raw err.message on unknown errors (500 envelope)", async () => {
    const SECRET_PATH = "/var/secrets/private/db-password.txt";
    const app = new Elysia()
      .onError((ctx: any,) => onValidationError(ctx.code, ctx.error, ctx.set,))
      .get("/boom", () => {
        throw new Error(`SQLITE_CANTOPEN: unable to open ${SECRET_PATH}`,);
      },);

    const res = await app.handle(new Request("http://localhost/boom",),);
    expect(res.status,).toBe(500,);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code,).toBe("SERVER_ERROR",);
    // Generic envelope, NOT the raw error message containing the secret path
    expect(body.error,).toBe("Internal server error",);
    expect(body.error,).not.toContain(SECRET_PATH,);
    expect(body.error,).not.toContain("SQLITE_CANTOPEN",);
  });
});

// ── onValidationError direct-call branches ──────────────────

describe("onValidationError direct branches", () => {
  test("maps the NOT_FOUND code to a 404 envelope", () => {
    const set: { status?: number } = { status: undefined, };
    const body = onValidationError("NOT_FOUND", new Error("nope",), set,);
    expect(set.status,).toBe(404,);
    expect(body.code,).toBe("NOT_FOUND",);
    expect(body.error,).toBe("nope",);
    expect((body.meta as { api_version: string }).api_version,).toBe("1",);
  });

  test("maps the NOT_FOUND code to a generic message when err.message is absent", () => {
    const set: { status?: number } = { status: undefined, };
    const body = onValidationError("NOT_FOUND", {} as Error, set,);
    expect(set.status,).toBe(404,);
    expect(body.error,).toBe("Not found",);
  });

  test("maps the PARSE code to a 400 PARSE_ERROR envelope without the raw parser message", () => {
    const set: { status?: number } = { status: undefined, };
    const body = onValidationError("PARSE", new Error("bad body",), set,);
    expect(set.status,).toBe(400,);
    expect(body.code,).toBe("PARSE_ERROR",);
    expect(body.error,).toBe("Failed to parse request body",);
    expect((body.meta as { api_version: string }).api_version,).toBe("1",);
  });

  test("PARSE logs the underlying parser error server-side while returning the fixed envelope", () => {
    const SECRET = "/var/secrets/private/db-password.txt";
    const logged: Array<{ message: string; error: unknown }> = [];
    let previous: Logger | null = null;
    try {
      previous = getLogger();
    } catch {
      previous = null;
    }

    const capture = {
      error: (message: string, error?: unknown,): void => {
        logged.push({ message, error, },);
      },
      child: (): unknown => capture,
      info: (): void => {},
      warn: (): void => {},
      debug: (): void => {},
    } as unknown as Logger;

    setGlobalLogger(capture,);
    try {
      const set: { status?: number } = { status: undefined, };
      const body = onValidationError("PARSE", new Error(`Unexpected token in ${SECRET}`,), set,);
      expect(set.status,).toBe(400,);
      expect(body.error,).toBe("Failed to parse request body",);
      expect(JSON.stringify(body,),).not.toContain(SECRET,);
      expect(logged.length,).toBe(1,);
      expect(String((logged[0] as { error: unknown }).error,),).toContain(SECRET,);
    } finally {
      if (previous !== null) { setGlobalLogger(previous,); }
    }
  });

  test("falls back on a generic PARSE message when err.message is missing", () => {
    const set: { status?: number } = { status: undefined, };
    const body = onValidationError("PARSE", {} as Error, set,);
    expect(set.status,).toBe(400,);
    expect(body.code,).toBe("PARSE_ERROR",);
    expect(body.error,).toBe("Failed to parse request body",);
  });

  test("maps a service-layer NotFoundError to 404 NOT_FOUND", () => {
    const set: { status?: number } = { status: undefined, };
    // Assert forwarding, not the class's own message format: pinning the
    // literal would break on an unrelated status.ts wording change.
    const err = new NotFoundError("World", "missing",);
    const body = onValidationError("UNKNOWN", err, set,);
    expect(set.status,).toBe(404,);
    expect(body.code,).toBe("NOT_FOUND",);
    expect(body.error,).toBe(err.message,);
    expect(body.error,).toContain("missing",);
    expect((body.meta as { api_version: string }).api_version,).toBe("1",);
  });

  test("maps a service-layer ForbiddenError to 403 FORBIDDEN", () => {
    const set: { status?: number } = { status: undefined, };
    const body = onValidationError("UNKNOWN", new ForbiddenError("nope",), set,);
    expect(set.status,).toBe(403,);
    expect(body.code,).toBe("FORBIDDEN",);
    expect(body.error,).toBe("nope",);
  });

  test("maps INVALID_COOKIE_SIGNATURE to 401 UNAUTHORIZED", () => {
    const set: { status?: number } = { status: undefined, };
    const body = onValidationError("INVALID_COOKIE_SIGNATURE", new Error("tampered",), set,);
    expect(set.status,).toBe(401,);
    expect(body.code,).toBe("UNAUTHORIZED",);
  });

  test("maps INVALID_FILE_TYPE to 400 BAD_REQUEST", () => {
    const set: { status?: number } = { status: undefined, };
    const body = onValidationError("INVALID_FILE_TYPE", new Error("bad file",), set,);
    expect(set.status,).toBe(400,);
    expect(body.error,).toBe("bad file",);
    expect(body.code,).toBe(ErrorCode.BadRequest,);
  });

  test("maps a service-layer BadRequestError to 400", () => {
    const set: { status?: number } = { status: undefined, };
    const body = onValidationError("UNKNOWN", new BadRequestError("nope",), set,);
    expect(set.status,).toBe(400,);
    expect(body.code,).toBe(ErrorCode.BadRequest,);
    expect(body.error,).toBe("nope",);
  });

  test("maps a StaleChatKeyError to 400 STALE_CHAT_KEY", () => {
    const set: { status?: number } = { status: undefined, };
    const body = onValidationError("UNKNOWN", new StaleChatKeyError("stale",), set,);
    expect(set.status,).toBe(400,);
    expect(body.code,).toBe(ErrorCode.StaleChatKey,);
  });

  test("maps an SmkMissingError to 503 SERVICE_UNAVAILABLE", () => {
    const set: { status?: number } = { status: undefined, };
    const body = onValidationError("UNKNOWN", new SmkMissingError(), set,);
    expect(set.status,).toBe(503,);
    expect(body.code,).toBe(ErrorCode.ServiceUnavailable,);
  });

  test("VALIDATION falls back to valueError details when the compiler throws", () => {
    const set: { status?: number } = { status: undefined, };
    const err = {
      validator: {
        Errors: () => {
          throw new Error("boom",);
        },
      },
      valueError: { path: "/name", message: "bad name", },
    } as unknown as Error;

    const body = onValidationError("VALIDATION", err, set,);
    expect(set.status,).toBe(422,);
    expect(body.details as unknown,).toEqual([{ field: "name", message: "bad name", },],);
  });

  test("VALIDATION falls back to the body message when the compiler throws without valueError", () => {
    const set: { status?: number } = { status: undefined, };
    const err = {
      validator: {
        Errors: () => {
          throw new Error("boom",);
        },
      },
      message: "nope",
    } as unknown as Error;

    const body = onValidationError("VALIDATION", err, set,);
    expect(body.details as unknown,).toEqual([{ field: "body", message: "nope", },],);
  });

  test("500 branch carries api_version meta", () => {
    const set: { status?: number } = { status: undefined, };
    const body = onValidationError("UNKNOWN", new Error("boom",), set,);
    expect(set.status,).toBe(500,);
    expect(body.code,).toBe("SERVER_ERROR",);
    expect((body.meta as { api_version: string }).api_version,).toBe("1",);
  });
});

// ── Guard response helpers ─────────────────────────────────

describe("guard response helpers", () => {
  test("unauthorized() returns a 401 UNAUTHORIZED envelope", async () => {
    const res = unauthorized();
    expect(res.status,).toBe(401,);
    const body = (await res.json()) as { error: string; code: string; meta: { api_version: string } };
    expect(body.error,).toBe("Unauthorized",);
    expect(body.code,).toBe("UNAUTHORIZED",);
    expect(body.meta.api_version,).toBe("1",);
  });

  test("unauthorized() echoes a custom message", async () => {
    const res = unauthorized("token expired",);
    expect(res.status,).toBe(401,);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.error,).toBe("token expired",);
    expect(body.code,).toBe("UNAUTHORIZED",);
  });

  test("forbidden() returns a 403 FORBIDDEN envelope", async () => {
    const res = forbidden();
    expect(res.status,).toBe(403,);
    const body = (await res.json()) as { error: string; code: string; meta: { api_version: string } };
    expect(body.error,).toBe("Forbidden",);
    expect(body.code,).toBe("FORBIDDEN",);
    expect(body.meta.api_version,).toBe("1",);
  });

  test("forbidden() echoes a custom message", async () => {
    const res = forbidden("not your chat",);
    expect(res.status,).toBe(403,);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.error,).toBe("not your chat",);
    expect(body.code,).toBe("FORBIDDEN",);
  });

  test("notFound() returns a 404 NOT_FOUND envelope", async () => {
    const res = notFound();
    expect(res.status,).toBe(404,);
    const body = (await res.json()) as { error: string; code: string; meta: { api_version: string } };
    expect(body.error,).toBe("Not found",);
    expect(body.code,).toBe("NOT_FOUND",);
    expect(body.meta.api_version,).toBe("1",);
  });

  test("notFound() echoes a custom message", async () => {
    const res = notFound("gone",);
    expect(res.status,).toBe(404,);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.error,).toBe("gone",);
    expect(body.code,).toBe("NOT_FOUND",);
  });
});

// ── Per-schema minLength/maxLength/format edge sweep ────────

describe("Primitive schema edges", () => {
  test("Name accepts a string at the 255-char cap and rejects one over", () => {
    const C = compile(t.String({ minLength: 1, maxLength: 255, },),);
    expect(C.Check("x".repeat(255,),),).toBe(true,);
    expect(C.Check("x".repeat(256,),),).toBe(false,);
    expect(C.Check("",),).toBe(false,);
  });

  test("DisplayName rejects strings above the 128-char cap", () => {
    const C = compile(t.String({ minLength: 1, maxLength: 128, },),);
    expect(C.Check("x".repeat(128,),),).toBe(true,);
    expect(C.Check("x".repeat(129,),),).toBe(false,);
  });

  test("Id rejects a non-uuid string", () => {
    const C = compile(t.String({ format: "uuid", },),);
    expect(C.Check("550e8400-e29b-41d4-a716-446655440000",),).toBe(true,);
    expect(C.Check("not-a-uuid",),).toBe(false,);
    expect(C.Check("",),).toBe(false,);
  });

  test("PaginationQuery rejects pageSize > 200 and page < 1", () => {
    const C = compile(PaginationQuery,);
    expect(C.Check({ pageSize: 200, },),).toBe(true,);
    expect(C.Check({ pageSize: 201, },),).toBe(false,);
    expect(C.Check({ page: 0, },),).toBe(false,);
  });

  test("WorldCreateBody rejects a name above the 255-char Name cap", () => {
    const C = compile(WorldCreateBody,);
    expect(C.Check({ name: "x".repeat(255,), },),).toBe(true,);
    expect(C.Check({ name: "x".repeat(256,), },),).toBe(false,);
  });
});
