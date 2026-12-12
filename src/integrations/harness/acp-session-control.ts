// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Session lifecycle, model/mode switching and read-only handshake facts. */

import { asRecord, toAcpError, } from "./acp-base";
import { AcpSessionTransport, } from "./acp-session-transport";
import { HarnessAcpError, type HarnessAcpSessionInfo, type HarnessEffortLevel, } from "./adapter-types";
import { type HarnessTurnTranscript, TurnTranscriptCollector, } from "./turn-transcript";

/** Config-option ids harnesses use for a reasoning-effort select. */
export const EFFORT_CONFIG_IDS = new Set(["effort", "reasoning_effort", "reasoningeffort",],);

/**
 * The advertised effort config-option id that accepts `level`, or null.
 * Only an option the session itself advertised can carry the request: a
 * harness that publishes none is left at its own default.
 * @param options - the session/new response
 * @param level - requested effort level
 * @returns the config-option id to set, or null when none can carry it
 */
function advertisedEffortOption(options: unknown, level: string,): string | null {
  const configOptions = asRecord(options,)?.configOptions;
  if (!Array.isArray(configOptions,)) { return null; }

  for (const entry of configOptions) {
    const record = asRecord(entry,);
    if (record === null) { continue; }

    const id = record.id;
    if (typeof id !== "string" || !EFFORT_CONFIG_IDS.has(id.toLowerCase(),)) { continue; }

    const values = Array.isArray(record.options,) ? record.options : [];
    const hasLevel = values.some((value,) => {
      const option = asRecord(value,);
      if (option?.value === level) { return true; }
      const nested = Array.isArray(option?.options,) ? option.options : [];
      return nested.some((inner,) => asRecord(inner,)?.value === level);
    },);

    if (hasLevel) { return id; }
  }

  return null;
}

export abstract class AcpSessionControl extends AcpSessionTransport {
  /**
   * Enumerate the advertised model list.
   * @returns core-facing model ids from the session's advertised models.
   * @throws {HarnessAcpError} kind `spawn`/`initialize`/`session` on failure
   */
  async enumerateModels(): Promise<string[]> {
    return this.advertisedModelIds(await this.ensureSession(),)
      .filter((v,) => v.length > 0)
      .map((v,) => this.toCoreModelId(v,));
  }

  /**
   * Switch the session model via session/set_config_option.
   * @throws {HarnessAcpError} kind `model` when the harness rejects the id
   */
  async setModel(modelId: string,): Promise<void> {
    try {
      const sessionId = (await this.ensureSession()).sessionId;
      await this.applySessionModel(sessionId, this.toWireModelId(modelId,),);
    } catch (error) {
      throw toAcpError("model", error,);
    }
  }

  /**
   * Request a reasoning-effort level via the session's advertised effort
   * config option. Nothing goes on the wire when the harness advertises no
   * effort option, or none that accepts the level.
   * @param level - requested level, in the shared wire vocabulary
   * @throws {HarnessAcpError} kind `session` when the harness rejects the option
   */
  async setEffort(level: HarnessEffortLevel,): Promise<void> {
    const session = await this.ensureSession();
    const configId = advertisedEffortOption(session.options, level,);
    if (configId === null) { return; }

    try {
      await this.rpc!.request("session/set_config_option", {
        sessionId: session.sessionId,
        configId,
        value: level,
      },);
    } catch (error) {
      throw toAcpError("session", error,);
    }
  }

  /**
   * The mode the session last confirmed via `session/set_mode`; null before
   * the first successful call.
   * @returns the confirmed mode id, or null.
   */
  currentModeId(): string | null {
    return this.modeId;
  }

  /**
   * Switch the session's mode (plan/act) via `session/set_mode`.
   * @param modeId - the mode id, or omitted for the profile-configured default
   * @returns the harness's reply (its confirmed mode when it echoes one)
   * @throws {HarnessAcpError} kind `session` when no mode id is known or the harness rejects it
   */
  async setMode(modeId?: string,): Promise<unknown> {
    const id = modeId ?? this.opts.mode;
    if (!id) {
      throw new HarnessAcpError("session", "no mode id: pass one or configure the profile's mode",);
    }

    try {
      const sessionId = (await this.ensureSession()).sessionId;
      const result = await this.rpc!.request("session/set_mode", { sessionId, modeId: id, },) as {
        currentModeId?: unknown;
      } | null;

      const confirmed = result && typeof result.currentModeId === "string" && result.currentModeId !== ""
        ? result.currentModeId
        : id;

      this.modeId = confirmed;
      return result;
    } catch (error) {
      throw toAcpError("session", error,);
    }
  }

  /**
   * Sessions the harness remembers, via `session/list`.
   * @returns session ids with their cwd, when the harness reports one.
   * @throws {HarnessAcpError} kind `session` on failure
   */
  async listSessions(): Promise<Array<{ sessionId: string; cwd: string | null }>> {
    try {
      await this.ensureTransport();
      const result = await this.rpc!.request("session/list", {},) as {
        sessions?: Array<{ sessionId?: unknown; cwd?: unknown }>;
      } | null;

      const sessions = Array.isArray(result?.sessions,) ? result.sessions : [];
      return sessions.flatMap((entry,) =>
        typeof entry?.sessionId === "string" && entry.sessionId !== ""
          ? [{ sessionId: entry.sessionId, cwd: typeof entry.cwd === "string" ? entry.cwd : null, },]
          : []
      );
    } catch (error) {
      throw toAcpError("session", error,);
    }
  }

  /**
   * Re-attach to a remembered session via `session/resume`, without replay:
   * the transcript restarts empty and the next prompt continues the session.
   * @param sessionId - the remembered session id
   * @throws {HarnessAcpError} kind `session` on failure
   */
  async resumeSession(sessionId: string,): Promise<void> {
    try {
      await this.ensureTransport();
      const result = await this.rpc!.request("session/resume", { sessionId, },);
      this.transcript = new TurnTranscriptCollector();
      this.session = { sessionId, options: result, };
    } catch (error) {
      throw toAcpError("session", error,);
    }
  }

  /**
   * Re-attach to a remembered session via `session/load`, replaying its
   * history: the harness re-emits `session/update` notifications, which the
   * engine folds into a fresh transcript.
   * @param sessionId - the remembered session id
   * @returns the replayed transcript
   * @throws {HarnessAcpError} kind `session` on failure
   */
  async loadSession(sessionId: string,): Promise<HarnessTurnTranscript> {
    try {
      await this.ensureTransport();
      if (this.agentCapabilities["loadSession"] !== true) {
        throw new HarnessAcpError("session", "session/load is not advertised by this agent",);
      }
      // Bind the target id BEFORE the request: the replay notifications name
      // it, and the foreign-session filter drops anything not naming the
      // bound session. The previous binding is restored on failure.

      const previous = this.session;
      this.session = { sessionId, options: previous?.options ?? null, };
      this.transcript = new TurnTranscriptCollector();
      try {
        const result = await this.rpc!.request("session/load", { sessionId, },);
        this.session = { sessionId, options: result, };
        return this.transcript.snapshot();
      } catch (error) {
        this.session = previous;
        throw error;
      }
    } catch (error) {
      throw toAcpError("session", error,);
    }
  }

  /**
   * The protocol version the agent selected at initialize; null before the
   * handshake. Read from the initialize RESULT, never from the request.
   */
  negotiatedProtocolVersion(): number | null {
    return this.version;
  }

  /**
   * Read-only handshake/session facts. Callers get copies: mutating them
   * cannot change what the adapter will use on the wire.
   */
  sessionInfo(): HarnessAcpSessionInfo {
    return {
      protocolVersion: this.version,
      modeId: this.modeId,
      authMethods: this.authMethods.map((method,) => ({ ...method, })),
      availableCommands: this.availableCommands.map((command,) => ({ ...command, })),
      logoutSupported: this.logoutSupported,
    };
  }

  /**
   * Delete a remembered session via the v2-only `session/delete` method.
   * ACP v2 gates this method on `capabilities.session.delete`; a v1 agent or
   * one that did not advertise it never sees the request (version alone is
   * NOT an invitation to assume the method exists).
   * @param sessionId - the session to delete
   * @throws {HarnessAcpError} kind `session` when unadvertised or rejected
   */
  async deleteSession(sessionId: string,): Promise<void> {
    await this.ensureTransport();
    const session = this.agentCapabilities["session"];
    const advertised = session !== null && typeof session === "object"
      ? (session as Record<string, unknown>)["delete"]
      : undefined;

    if (this.version !== 2 || advertised === undefined || advertised === null) {
      throw new HarnessAcpError("session", "v2 session/delete is not advertised by this agent",);
    }

    try {
      await this.rpc!.request("session/delete", { sessionId, },);
    } catch (error) {
      throw toAcpError("session", error,);
    }
  }
}
