// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Generation-route guards shared byte-for-byte across the media routes.
 * Callers keep their own byte estimates, asset types and placement in the
 * request pipeline; only the identical refusal logic lives here.
 */

import type { Kysely, } from "kysely";
import type { AssetType, } from "../db/enums";
import type { DB, } from "../db/schema";
import { ErrorCode, } from "../routes/http-utils/status";

/** 409 response when a generation was cancelled before its output was persisted. */
export function cancelledGenerationResponse(): Response {
  return Response.json({ error: "Generation cancelled", status: 409, }, { status: 409, },);
}

/** Options for the pre-provider storage refusal guard. */
export interface RefuseIfStorageFullOpts {
  database: Kysely<DB>;
  uploadDir: string;
  estimatedBytes: number;
  assetType: AssetType;
}

/**
 * Refuse before a provider call when the projected output cannot fit the
 * hard byte budget. The lazy import keeps the off-by-default path cheap.
 * @returns A refusal Response, or undefined when the write may proceed.
 * @throws Re-throws non-quota failures from the quota engine.
 */
export async function refuseIfStorageFull({
  database,
  uploadDir,
  estimatedBytes,
  assetType,
}: RefuseIfStorageFullOpts,): Promise<Response | undefined> {
  const { assertGenerationFitsStorage, quotaExceededResponse, storageUnavailableResponse, StorageWriteRefusedError, } =
    await import("../federation/storage-quota");

  try {
    await assertGenerationFitsStorage({
      database,
      uploadDir,
      estimatedBytes,
      assetType,
    },);
  } catch (error) {
    if (error instanceof StorageWriteRefusedError) {
      return error.errorCode === ErrorCode.QuotaExceeded
        ? quotaExceededResponse(error,)
        : storageUnavailableResponse(error,);
    }

    throw error;
  }

  return undefined;
}
