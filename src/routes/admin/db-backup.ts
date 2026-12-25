// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 380
import { Elysia, t, } from "elysia";
import { randomUUID, } from "node:crypto";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import { Readable, } from "node:stream";
import { ASSETS_DEFAULTS, } from "../../config/sections/assets";
import {
  createDbBackup,
  dbBackupDir,
  hasSqliteHeader,
  InvalidSnapshotError,
  listDbBackups,
  liveDbPath,
  resolveBackupPath,
  restoreDbBackup,
  validateSqliteSnapshot,
} from "../../db/backup-restore";
import { getSqliteDatabase, resetDatabaseSingleton, } from "../../db/index";
import { getLogger, } from "../../logger";
import { asError, } from "../../utils";
import { parseIntOr, } from "../../utils/parse-number";
import {
  ADMIN_NAME_PATTERN,
  AdminDbBackupRestoreBody,
  ErrorResponse,
} from "../../validation/schemas";
import {
  ErrorCode,
  HttpStatus,
  jsonError,
  jsonResponse,
  withPermissionAuth,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { invalidPayloadOnError, } from "./setup-shared";
import type { AdminRouteOpts, } from "./types";

const BACKUP_NAME_RE = new RegExp(ADMIN_NAME_PATTERN,);

// Multipart framing (boundaries, part headers) rides on top of the file bytes;
// the streaming cap allows this much above `maxBytes` so a snapshot that is
// exactly at the cap is still accepted.
const MULTIPART_OVERHEAD_BYTES = 8 * 1024;

// Bun 1.4.4 omits O_NOFOLLOW from os.constants; these are the verified Linux
// and Darwin values (O_RDONLY is 0 on POSIX). The lstat/fstat inode match is
// the portable backstop.
const NOFOLLOW_FLAG = process.platform === "linux"
  ? 0o400000
  : process.platform === "darwin"
  ? 0x10000
  : 0;

function downloadUnavailable(): Response {
  return jsonError({
    message: "Backup not found or unavailable",
    status: HttpStatus.NotFound,
    code: ErrorCode.NotFound,
  },);
}

const tBackupMeta = t.Object({ name: t.String(), sizeBytes: t.Number(), },);

/**
 * Admin database backup/restore routes.
 *
 * GET  /api/admin/db/backup  — list snapshot files (name, size, mtime)
 * POST /api/admin/db/backup  — write a consistent snapshot via VACUUM INTO
 * POST /api/admin/db/restore — validate + restore a snapshot (restart required)
 *
 * Restore semantics: the live handles are closed and the snapshot atomically
 * replaces the database file; previously captured Kysely handles are dead
 * afterwards, so the response carries `restartRequired: true`. See
 * `restoreDbBackup` in src/db/backup-restore.ts for the documented decision.
 * @param opts
 * @param prefix
 * @returns {Elysia}
 */
export function dbBackupRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  const dir = dbBackupDir();
  const log = (): ReturnType<ReturnType<typeof getLogger>["child"]> =>
    getLogger().child({ module: "admin-db-backup", },);

  return (
    new Elysia({ name: "admin-db-backup", },)
      .onError(invalidPayloadOnError("Invalid database restore payload",),)
      .get(`${prefix}/admin/db/backup`, async (ctx,) => {
        return withPermissionAuth(requestAuth(ctx,), "admin.backup", async () => {
          return jsonResponse({ backups: listDbBackups(dir,), },);
        },);
      }, {
        response: {
          200: t.Object({
            backups: t.Array(t.Object({
              name: t.String(),
              sizeBytes: t.Number(),
              modifiedAt: t.String(),
            },),),
          },),
          401: ErrorResponse,
          403: ErrorResponse,
        },
      },)
      .post(`${prefix}/admin/db/backup`, async (ctx,) => {
        return withPermissionAuth(requestAuth(ctx,), "admin.backup", async () => {
          const sqlite = getSqliteDatabase();
          if (!sqlite) {
            return jsonError({
              message: "No database connection is available",
              status: HttpStatus.InternalServerError,
              code: ErrorCode.ServerError,
            },);
          }

          try {
            const backup = await createDbBackup({ sqlite, dir, },);
            log().info("Admin requested database backup", { userId: requestAuth(ctx,).userId, name: backup.name, },);
            return jsonResponse({ backup: { name: backup.name, sizeBytes: backup.sizeBytes, }, }, HttpStatus.Created,);
          } catch (error) {
            log().error("Database backup failed", asError(error,),);
            return jsonError({
              message: `Backup failed: ${asError(error,).message}`,
              status: HttpStatus.InternalServerError,
              code: ErrorCode.ServerError,
            },);
          }
        },);
      }, {
        response: {
          201: t.Object({ backup: t.Object({ name: t.String(), sizeBytes: t.Number(), },), },),
          401: ErrorResponse,
          403: ErrorResponse,
          500: ErrorResponse,
        },
      },)
      .post(`${prefix}/admin/db/restore`, async (ctx,) => {
        return withPermissionAuth(requestAuth(ctx,), "admin.backup", async () => {
          const sqlite = getSqliteDatabase();
          if (!sqlite) {
            return jsonError({
              message: "No database connection is available",
              status: HttpStatus.InternalServerError,
              code: ErrorCode.ServerError,
            },);
          }

          let backupPath: string;
          try {
            backupPath = resolveBackupPath(dir, ctx.body.name,);
          } catch {
            return jsonError({
              message: "Backup not found or invalid name",
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }

          try {
            const result = await restoreDbBackup({
              backupPath,
              livePath: liveDbPath(opts.config.server,),
              sqlite,
              dir,
              closeDb: resetDatabaseSingleton,
            },);

            log().warn("Database restored; restart required", {
              userId: requestAuth(ctx,).userId,
              name: ctx.body.name,
              preRestoreBackup: result.preRestoreBackup,
            },);

            return jsonResponse({
              restored: true,
              restartRequired: true,
              preRestoreBackup: result.preRestoreBackup,
            },);
          } catch (error) {
            if (error instanceof InvalidSnapshotError) {
              return jsonError({
                message: error.message.startsWith("Refusing to restore an OpenWebUI database",)
                  ? `Restore failed: ${error.message}`
                  : "Restore failed: snapshot is not a valid SQLite database",
                status: HttpStatus.BadRequest,
                code: ErrorCode.BadRequest,
              },);
            }

            log().error("Database restore failed", asError(error,),);
            return jsonError({
              message: "Restore failed",
              status: HttpStatus.InternalServerError,
              code: ErrorCode.ServerError,
            },);
          }
        },);
      }, {
        body: AdminDbBackupRestoreBody,
        response: {
          200: t.Object({
            restored: t.Boolean(),
            restartRequired: t.Boolean(),
            preRestoreBackup: t.String(),
          },),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          500: ErrorResponse,
        },
      },)
      .get(`${prefix}/admin/db/backup/:name`, async (ctx,) => {
        const auth = requestAuth(ctx,);
        return withPermissionAuth(auth, "admin.backup", async () => {
          if (typeof ctx.params.name !== "string" || !BACKUP_NAME_RE.test(ctx.params.name,)) {
            return jsonError({
              message: "Invalid database backup name",
              status: HttpStatus.BadRequest,
              code: ErrorCode.ValidationError,
            },);
          }

          let resolved: string;
          try {
            resolved = resolveBackupPath(dir, ctx.params.name,);
          } catch {
            return jsonError({
              message: "Backup not found or invalid name",
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }

          // Characterize before opening: a swap between resolve and open fails
          // the fstat inode match below even where no no-follow flag exists.
          let before: fs.Stats;
          try {
            before = await fsPromises.lstat(resolved,);
          } catch (error) {
            log().error("Database backup download stat failed", asError(error,),);

            return downloadUnavailable();
          }

          if (!before.isFile()) {
            return downloadUnavailable();
          }

          let fd: number | undefined;
          let stream: ReturnType<typeof fs.createReadStream> | undefined;
          try {
            fd = fs.openSync(resolved, NOFOLLOW_FLAG,);
            const after = fs.fstatSync(fd,);
            if (!after.isFile() || after.dev !== before.dev || after.ino !== before.ino) {
              throw new Error("Backup file changed while opening",);
            }

            stream = fs.createReadStream("", { fd, autoClose: true, },);
            fd = undefined; // the stream owns the fd from here on
            const body = Readable.toWeb(stream,) as unknown as ReadableStream<Uint8Array>;
            log().info("Admin downloaded database backup", { userId: auth.userId, name: ctx.params.name, },);
            return new Response(body, {
              headers: {
                "Content-Type": "application/octet-stream",
                "Content-Disposition": `attachment; filename="${ctx.params.name}"`,
              },
            },);
          } catch (error) {
            if (stream) {
              stream.destroy();
            } else if (fd !== undefined) {
              try {
                fs.closeSync(fd,);
              } catch { /* best-effort fd cleanup */ }
            }

            log().error("Database backup download failed", asError(error,),);

            return downloadUnavailable();
          }
        },);
      }, {
        response: {
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
        detail: {
          summary: "Download a database backup snapshot",
          description:
            "Streams a named SQLite snapshot from the server-derived backup directory. Only bare file names are accepted; path traversal is rejected.",
          tags: ["Admin", "Database backups",],
        },
      },)
      .post(`${prefix}/admin/db/backup/upload`, async (ctx,) => {
        const auth = requestAuth(ctx,);
        return withPermissionAuth(auth, "admin.backup", async () => {
          const maxBytes = opts.config.assets?.maxFileSize ?? ASSETS_DEFAULTS.maxFileSize;
          const contentType = ctx.request.headers.get("content-type",) ?? "";
          if (!contentType.includes("multipart/form-data",)) {
            return jsonError({ message: "Expected multipart/form-data", status: HttpStatus.BadRequest, },);
          }

          const tooLarge = (): Response =>
            jsonError({
              message: `Snapshot too large (max ${maxBytes} bytes)`,
              status: HttpStatus.UnprocessableEntity,
              code: ErrorCode.BadRequest,
            },);

          const bodyLimit = maxBytes + MULTIPART_OVERHEAD_BYTES;
          const declaredLength = parseIntOr(ctx.request.headers.get("content-length",) ?? "", Number.NaN,);
          if (Number.isFinite(declaredLength,) && declaredLength > bodyLimit) {
            return tooLarge();
          }

          let form: FormData;
          let exceeded = false;
          try {
            const body = ctx.request.body;
            if (body === null) {
              form = await ctx.request.formData();
            } else {
              let seen = 0;
              const counted = body.pipeThrough(
                new TransformStream<Uint8Array, Uint8Array>({
                  transform(chunk, controller,) {
                    seen += chunk.byteLength;
                    if (seen > bodyLimit) {
                      exceeded = true;
                      controller.error(new Error("Upload body exceeded the configured cap",),);
                      return;
                    }

                    controller.enqueue(chunk,);
                  },
                },),
              );

              const init: RequestInit & { duplex?: "half" } = { body: counted, duplex: "half", };
              form = await new Request(ctx.request, init,).formData();
            }
          } catch {
            return exceeded
              ? tooLarge()
              : jsonError({ message: "Failed to parse upload", status: HttpStatus.BadRequest, },);
          }

          const file = form.get("file",);
          if (!file || !(file instanceof File)) {
            return jsonError({ message: "file field is required", status: HttpStatus.BadRequest, },);
          }

          if (file.size > maxBytes) {
            return tooLarge();
          }

          const name = file.name;
          if (!BACKUP_NAME_RE.test(name,) || name.includes("..",) || !name.endsWith(".db",)) {
            return jsonError({ message: "Invalid snapshot name", status: HttpStatus.BadRequest, },);
          }

          const target = path.join(dir, name,);
          const tmp = path.join(dir, `.upload-${randomUUID()}.tmp`,);
          try {
            await fsPromises.mkdir(dir, { recursive: true, },);
            await Bun.write(tmp, file,);
            if (!hasSqliteHeader(tmp,)) {
              return jsonError({
                message: "Snapshot is not a SQLite database file",
                status: HttpStatus.BadRequest,
                code: ErrorCode.BadRequest,
              },);
            }

            validateSqliteSnapshot(tmp,);
            try {
              await fsPromises.link(tmp, target,);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === "EEXIST") {
                return jsonError({
                  message: "Snapshot already exists",
                  status: HttpStatus.Conflict,
                  code: ErrorCode.Conflict,
                },);
              }

              throw error;
            }

            await fsPromises.unlink(tmp,);
            const sizeBytes = (await fsPromises.stat(target,)).size;
            log().info("Admin uploaded database backup", { userId: auth.userId, name, sizeBytes, },);
            return jsonResponse({ backup: { name, sizeBytes, }, }, HttpStatus.Created,);
          } catch (error) {
            if (error instanceof InvalidSnapshotError) {
              const isOpenWebUi = error.message.startsWith("Refusing to restore an OpenWebUI database",);
              return jsonError({
                message: isOpenWebUi ? error.message : "Snapshot is not a valid SQLite database",
                status: HttpStatus.BadRequest,
                code: ErrorCode.BadRequest,
              },);
            }

            log().error("Database snapshot upload failed", asError(error,),);
            return jsonError({
              message: "Upload failed",
              status: HttpStatus.InternalServerError,
              code: ErrorCode.ServerError,
            },);
          } finally {
            await fsPromises.unlink(tmp,).catch(() => {/* best-effort temp cleanup */},);
          }
        },);
      }, {
        parse: "none",
        response: {
          201: t.Object({ backup: tBackupMeta, },),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          409: ErrorResponse,
          422: ErrorResponse,
          500: ErrorResponse,
        },
        detail: {
          summary: "Upload a database backup snapshot",
          description:
            "Multipart upload of a SQLite snapshot (file field, .db name, byte cap from assets.maxFileSize). Validates the SQLite header and loop-lore schema before writing. Bare names only; traversal is rejected.",
          tags: ["Admin", "Database backups",],
        },
      },)
  );
}
