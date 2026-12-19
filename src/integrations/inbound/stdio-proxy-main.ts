// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared `--proxy` entrypoint for the inbound stdio servers (ACP + MCP):
 * own stdio, relay bytes to the running server's local-only listener, and
 * exit when the relay ends. The database is never opened here - ops run
 * (and are audited) server-side. Per-protocol differences are only the
 * wire protocol tag, the display label in log lines, and the log module.
 */

import { loadConfig, } from "../../config/load";
import type { Config, } from "../../config/schema";
import { setEffectiveServerBind, type StateEnv, } from "../../config/state-dir";
import { createLogger, getLogger, } from "../../logger";
import { asError, } from "../../utils";
import { resolveProxyClient, type StdioProxyProtocol, } from "./stdio-proxy";
import { runStdioProxyRelay, } from "./stdio-proxy-relay";

/** Options for {@link runStdioProxyMain}: protocol tag + log identity + stdio seams. */
export interface StdioProxyMainOpts {
  protocol: StdioProxyProtocol;
  label: string;
  module: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  env?: StateEnv;
  config?: Config;
}

/**
 * `--proxy [addr]` entrypoint: own stdio, relay bytes to the running
 * server's local-only listener, and exit when the relay ends. stdio
 * EOF/close ends only this relay; the server keeps running.
 * @param addrArg - the `--proxy` address arg (empty reads the addr file)
 * @param opts - protocol/label/module plus stdio/env/config seams (default: this process + loaded config); tests pass fakes
 */
export async function runStdioProxyMain(
  addrArg: string,
  opts: StdioProxyMainOpts,
): Promise<void> {
  createLogger();
  const logger = getLogger();
  const config = opts.config ?? loadConfig();
  setEffectiveServerBind(config.server,);
  let client;
  try {
    client = resolveProxyClient(addrArg, opts.env,);
  } catch (error) {
    logger.warn(
      `inbound ${opts.label} stdio proxy refused to start: ${asError(error,).message}`,
      { module: opts.module, },
    );

    process.exitCode = 1;
    return;
  }

  const code = await runStdioProxyRelay({
    input: opts.input ?? process.stdin,
    output: opts.output ?? process.stdout,
    addr: client.addr,
    token: client.token,
    protocol: opts.protocol,
  },);

  if (code !== 0) {
    logger.error(`inbound ${opts.label} stdio proxy relay failed`, undefined, { module: opts.module, },);
    process.exitCode = 1;
    return;
  }

  logger.info(`inbound ${opts.label} stdio proxy closed; the server keeps running`, { module: opts.module, },);
}
