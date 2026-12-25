// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Authenticate/logout and the advertised auth-method catalog. */

import { ACP_AUTH_REQUIRED_REASON, } from "./acp-auth-required";
import { asRecord, bounded, MAX_FIELD_CHARS, toAcpError, } from "./acp-base";
import { AcpUsage, } from "./acp-usage";
import { HarnessAcpError, type HarnessAuthMethod, } from "./adapter-types";

/** Capture only stable auth descriptors; terminal args/env may carry secrets. */
export function toAuthMethods(value: unknown,): HarnessAuthMethod[] {
  if (!Array.isArray(value,)) { return []; }
  const methods: HarnessAuthMethod[] = [];
  for (const item of value.slice(0, 16,)) {
    const entry = asRecord(item,);
    const id = entry ? bounded(entry.id, MAX_FIELD_CHARS,) : null;
    const name = entry ? bounded(entry.name, MAX_FIELD_CHARS,) : null;
    if (!id || !name) { continue; }
    methods.push({
      id,
      name,
      description: entry && typeof entry.description === "string" ? entry.description.slice(0, 512,) : null,
      type: entry?.type === "terminal" ? "terminal" : "agent",
    },);
  }

  return methods;
}

/** `logout` is callable only when the agent advertised it at initialize. */
export function advertisesLogout(init: { agentCapabilities?: unknown; capabilities?: unknown } | null,): boolean {
  for (const caps of [init?.agentCapabilities, init?.capabilities,]) {
    const auth = asRecord(asRecord(caps,)?.auth,);
    if (auth && "logout" in auth && auth.logout !== undefined && auth.logout !== null) { return true; }
  }

  return false;
}

export abstract class AcpAuth extends AcpUsage {
  /**
   * Run the vendor's login-only `authenticate` flow. The request carries
   * only the method id — no credentials are collected or sent. Opt-in only,
   * so a default profile never advertises or triggers an auth request.
   * @throws {HarnessAcpError} kind `auth_required` when not opted in or the
   *   request fails; the error message never echoes wire data.
   */
  async authenticate(methodId?: string,): Promise<void> {
    if (!this.opts.terminalAuth) {
      throw new HarnessAcpError("auth_required", ACP_AUTH_REQUIRED_REASON,);
    }

    try {
      await this.ensureTransport();
      const selected = this.authMethodId(methodId,);
      await this.rpc!.request("authenticate", { methodId: selected, },);
    } catch (error) {
      throw toAcpError("auth_required", error,);
    }
  }

  /**
   * Pick a protocol-driven method from the advertised catalog.
   * @throws {HarnessAcpError} kind `auth_required` for an unadvertised id
   */
  private authMethodId(requested: string | undefined,): string {
    const agentMethods = this.authMethods.filter((method,) => method.type !== "terminal");
    if (requested !== undefined) {
      if (!agentMethods.some((method,) => method.id === requested)) {
        throw new HarnessAcpError("auth_required", "requested auth method is not advertised",);
      }

      return requested;
    }

    // Agents that advertise nothing keep the historical login-only id.
    return agentMethods[0]?.id ?? "opencode-login";
  }

  /**
   * End the authenticated state via ACP's `logout` method (there is no
   * `auth/logout` method in the protocol). An agent that did not advertise
   * `agentCapabilities.auth.logout` never sees the request.
   * @throws {HarnessAcpError} kind `auth` when unadvertised or rejected
   */
  async logout(): Promise<void> {
    try {
      await this.ensureTransport();
      if (!this.logoutSupported) {
        throw new HarnessAcpError("auth", "logout is not advertised by this agent",);
      }

      await this.rpc!.request("logout", {},);
    } catch (error) {
      throw toAcpError("auth", error,);
    }
  }
}
