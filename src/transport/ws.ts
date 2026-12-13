// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { randomUUID, } from "node:crypto";
import { TransportProtocol, } from "../db/enums";
import { TransportBase, type TransportBaseOptions, } from "./base";
import { TransportError, TransportErrorCode, } from "./errors";
import type { Connection, } from "./protocol.unified";

interface WsOptions extends TransportBaseOptions {
  url?: string;
  pingInterval?: number;
}

/** */
export class WsHandler extends TransportBase<WsOptions> {
  private ws: WebSocket | undefined;
  private pingInterval: ReturnType<typeof setInterval> | undefined;
  private pendingMessages: (string | Uint8Array)[] = [];
  /** The deferred "open" listener registered by attach(); removed on flush, re-attach, error, and close. */
  private openListener: (() => void) | undefined;

  /**
   * @param options
   */
  constructor(options: WsOptions = {},) {
    super(options,);
  }

  /** */
  /**
   * @returns {TransportProtocol}
   */
  protected getProtocol(): TransportProtocol {
    return TransportProtocol.WebSocket;
  }

  /** */
  /**
   * @returns {Record<string, unknown>}
   */
  protected getMetadata(): Record<string, unknown> {
    return {
      pingPong: true,
      pingInterval: this.options.pingInterval ?? 30_000,
    };
  }

  /** */
  /**
   * @returns {Connection}
   */
  protected override createConnection(): Connection {
    const id = randomUUID();
    const remoteAddr = this.options.url ?? `${this.options.host ?? "localhost"}:${this.options.port ?? 3000}`;

    return {
      id,
      protocol: TransportProtocol.WebSocket,
      remoteAddr,
      metadata: this.getMetadata(),
    };
  }

  /** */
  /**
   * @returns {Promise<Connection>}
   */
  override async connect(): Promise<Connection> {
    const conn = await super.connect();
    if (this.options.url) {
      this.pingInterval = setInterval(() => {
        // Bun's WebSocket exposes ping(), but the lib.dom type in scope here
        // does not — cast once to the narrow shape actually used.
        const sock = this.ws as unknown as { ping?: () => void } | undefined;
        sock?.ping?.();
      }, this.options.pingInterval ?? 30_000,);
    }

    return conn;
  }

  /**
   * Detach the pending deferred-open listener from the current socket.
   * BUG-wshandler-stale-open: a listener left behind after the socket opened,
   * failed, or the attach was superseded would flush into the wrong (or dead)
   * socket if the old socket emitted "open" later.
   */
  private clearOpenListener(): void {
    if (this.openListener && this.ws) {
      this.ws.removeEventListener("open", this.openListener,);
    }

    this.openListener = undefined;
  }

  /**
   * @param ws
   */
  attach(ws: WebSocket,): void {
    this.clearOpenListener();
    this.ws = ws;
    // BUG-wshandler-queue: drain messages that were buffered while the
    // previous socket was disconnected. The new ws may not be OPEN yet
    // (still in CONNECTING) — wait for open before flushing. Cap the queue
    // depth inside send() to prevent unbounded growth during long outages.
    if (ws.readyState === WebSocket.OPEN) {
      this.flushPending();
    } else {
      this.openListener = () => {
        this.clearOpenListener();
        this.flushPending();
      };

      ws.addEventListener("open", this.openListener, { once: true, },);
    }
  }

  /** Drain pendingMessages into the current socket and clear the queue. */
  /**
   * @throws {Error}
   * @returns {void}
   */
  private flushPending(): void {
    if (!this.ws) { return; }
    const queue = this.pendingMessages;
    this.pendingMessages = [];
    for (const [index, data,] of queue.entries()) {
      try {
        this.ws.send(typeof data === "string" ? data : (data as unknown as Parameters<WebSocket["send"]>[0]),);
      } catch (err) {
        // Re-buffer from the FAILED index. indexOf() found the first equal
        // value and re-queued payloads that had already gone out.
        this.pendingMessages.unshift(...queue.slice(index,),);
        throw err;
      }
    }
  }

  /**
   * @param data
   * @returns resolves once the payload is handed to the socket or buffered for a later flush
   * @throws {TransportError} when the transport is closed or not yet connected
   */
  send(data: string | Uint8Array,): Promise<void> {
    this.ensureConnected();

    // BUG-wshandler-send-on-closed: a CLOSING/CLOSED socket can never drain a
    // buffered payload — reject instead of silently queueing (the queue cap
    // would then drop the oldest frames without any error reaching the caller).
    if (this.ws && (this.ws.readyState === WebSocket.CLOSING || this.ws.readyState === WebSocket.CLOSED)) {
      throw new TransportError("websocket is closing or closed", {
        code: TransportErrorCode.ConnectionClosed,
      },);
    }

    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(typeof data === "string" ? data : (data as unknown as Parameters<WebSocket["send"]>[0]),);
      return Promise.resolve();
    }

    // BUG-wshandler-queue: cap queue depth (drop oldest beyond N=1000)
    // so a long outage cannot grow pendingMessages without bound.
    const MAX_PENDING = 1000;
    if (this.pendingMessages.length >= MAX_PENDING) {
      this.pendingMessages.shift();
    }

    this.pendingMessages.push(data,);
    return Promise.resolve();
  }

  /** */
  /**
   * @returns {Promise<void>}
   */
  override close(): Promise<void> {
    if (this.pingInterval) {
      clearInterval(this.pingInterval,);
      this.pingInterval = undefined;
    }

    // BUG-wshandler-close-state: clear the socket and any still-buffered
    // payloads so stale state cannot survive close() (or flush queued frames
    // into a socket that can never send again).
    this.clearOpenListener();
    this.pendingMessages = [];
    if (this.ws) {
      this.ws.close(1000, "client close",);
      this.ws = undefined;
    }

    return super.close();
  }
}

/**
 * @param options
 * @returns {WsHandler}
 */
export function createWsHandler(options: WsOptions = {},): WsHandler {
  return new WsHandler(options,);
}
