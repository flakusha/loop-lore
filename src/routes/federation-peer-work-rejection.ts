// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/routes/federation-peer-work-rejection.ts — peer-work rejection
// serialization, bearer extraction, and executor failure classification.
// Split out of `federation-peer-work.ts` (size budget).
import { PeerWorkErrorCode, } from "../federation/peer-work-wire";
import { getChildLogger, } from "../logger";
import { API_META, ErrorCode, HttpStatus, type HttpStatusCode, } from "./http-utils";

/** 499 is a non-standard "client closed request"; no constant exists for it. */
const HTTP_CLIENT_CLOSED = 499;

/** Envelope `code` for each namespaced rejection, so clients read both. */
const ENVELOPE_CODE: Record<PeerWorkErrorCode, ErrorCode> = {
  [PeerWorkErrorCode.NotConfigured]: "SERVICE_UNAVAILABLE",
  [PeerWorkErrorCode.InvalidOrigin]: "BAD_REQUEST",
  [PeerWorkErrorCode.PeerUntrusted]: "FORBIDDEN",
  [PeerWorkErrorCode.WorkloadTrustRequired]: "FORBIDDEN",
  [PeerWorkErrorCode.ClassNotAllowed]: "FORBIDDEN",
  [PeerWorkErrorCode.CredentialRejected]: "FORBIDDEN",
  [PeerWorkErrorCode.InvalidRequest]: "BAD_REQUEST",
  [PeerWorkErrorCode.RelayLoopDetected]: "BAD_REQUEST",
  [PeerWorkErrorCode.RelayHopLimitExceeded]: "BAD_REQUEST",
  [PeerWorkErrorCode.RelayNoNextHop]: "FORBIDDEN",
  [PeerWorkErrorCode.QuotaExceeded]: ErrorCode.TooManyRequests,
  [PeerWorkErrorCode.Failed]: "SERVER_ERROR",
  [PeerWorkErrorCode.Cancelled]: "SERVER_ERROR",
};

/** A rejection, ready to serialize. */
export interface PeerWorkRejection {
  status: HttpStatusCode | number;
  errorCode: PeerWorkErrorCode;
  message: string;
}

/**
 * Serialize a rejection in the existing error envelope, with the namespaced
 * `error_code` in `data` for the calling peer to route on. Never echoes the
 * value that failed.
 * @param rejection
 * @returns {Response}
 */
export function peerWorkRejectionResponse(rejection: PeerWorkRejection,): Response {
  return Response.json(
    {
      error: rejection.message,
      code: ENVELOPE_CODE[rejection.errorCode],
      meta: API_META,
      data: { error_code: rejection.errorCode, },
    },
    { status: rejection.status, },
  );
}

/**
 * Extract the bearer credential every workload-trusted peer must present.
 * Returns null for a missing or non-Bearer header, which the trust chain
 * treats as absent.
 * @param header Raw `Authorization` header value.
 * @returns {string | null}
 */
export function readBearerCredential(header: string | null,): string | null {
  const match = header === null ? null : /^Bearer\s+(\S+)$/i.exec(header.trim(),);
  return match?.[1] ?? null;
}

/** Classify an executor failure: an aborted attempt is a cancellation, else 500. */
export function classifyExecutorFailure(error: unknown, signal: AbortSignal,): PeerWorkRejection {
  if (signal.aborted || (error instanceof Error && error.name === "AbortError")) {
    return {
      status: HTTP_CLIENT_CLOSED,
      errorCode: PeerWorkErrorCode.Cancelled,
      message: "peer workload cancelled before any output",
    };
  }

  // The raw executor error is for the server log only; a peer caller learns
  // only that the workload failed.
  getChildLogger("federation/peer-work",)?.error(
    "peer workload failed",
    error instanceof Error ? error : undefined,
  );

  return {
    status: HttpStatus.InternalServerError,
    errorCode: PeerWorkErrorCode.Failed,
    message: "peer workload failed",
  };
}
