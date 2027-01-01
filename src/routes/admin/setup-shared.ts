// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared error-mapping helpers for the operator setup routes
 * (sd-setup factory, setup-providers, db-backup, llama-swap): schema
 * violations answer with the same 400 the semantic validation returns,
 * and a rejected payload of a known error class maps onto its status.
 */
import {
  ErrorCode,
  HttpStatus,
  jsonError,
} from "../http-utils";

/** Error classes the setup routes map onto HTTP responses. */
type MappableErrorClass = new(...args: never[]) => Error;

/**
 * Map a rejected setup payload onto its 400.
 * @param error - the thrown error
 * @param ErrorClass - the validation error class the route throws
 * @returns the 400 response, or undefined when the error is not ours
 */
export function validationRejection(
  error: unknown,
  ErrorClass: MappableErrorClass,
): Response | undefined {
  if (!(error instanceof ErrorClass)) { return undefined; }
  return jsonError({
    message: error.message,
    status: HttpStatus.BadRequest,
    code: ErrorCode.ValidationError,
  },);
}

/**
 * Map a failed downstream operation onto its 502.
 * @param error - the thrown error
 * @param ErrorClass - the error class the operation throws
 * @returns the 502 response, or undefined when the error is not ours
 */
export function badGatewayRejection(
  error: unknown,
  ErrorClass: MappableErrorClass,
): Response | undefined {
  if (!(error instanceof ErrorClass)) { return undefined; }
  return jsonError({
    message: error.message,
    status: HttpStatus.BadGateway,
    code: ErrorCode.BadGateway,
  },);
}

/**
 * Build the Elysia error handler that answers schema violations with a
 * 400 carrying `message` (operator input errors, not protocol errors).
 * @param message - the 400 message for a schema-violating payload
 * @returns the onError handler
 */
export function invalidPayloadOnError(message: string,) {
  return ({ code, }: { code: unknown },): Response | undefined => {
    if (code !== "VALIDATION") { return undefined; }
    return jsonError({
      message,
      status: HttpStatus.BadRequest,
      code: ErrorCode.ValidationError,
    },);
  };
}
