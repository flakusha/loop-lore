// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared harness for the browser-model worker protocol suites: a capturing
 * `postMessage`, an owned per-process fixture dir under the worktree's
 * gitignored `.tmp/`, a bounded wait for worker answers, and a handler
 * capture that fails fast when the worker never registered `onmessage`.
 */

import { afterAll, afterEach, beforeEach, } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile, } from "node:fs/promises";
import { join, } from "node:path";

export interface PostedMessage {
  kind: string;
  id?: number;
  message?: string;
  engine?: string;
}

interface WorkerScope {
  onmessage: ((event: { data: unknown },) => void) | null;
  postMessage: (message: unknown,) => void;
}

const scope = globalThis as unknown as WorkerScope;

/**
 * Register the per-file protocol hooks (global beforeEach/afterEach/afterAll)
 * and return the capturing handle plus the current fixture dir.
 * @param prefix - unique mkdtemp prefix under the worktree's .tmp/
 * @returns the posted-message list, the fixture dir accessor and a writer
 */
export function useWorkerProtocol(prefix: string,): {
  posted: PostedMessage[];
  fixtureDir: () => string;
  writeFixture: (name: string, content: string,) => Promise<string>;
} {
  const posted: PostedMessage[] = [];
  const originalPostMessage = scope.postMessage;
  const originalOnmessage = scope.onmessage;
  const scratchRoot = join(import.meta.dir, "..", "..", ".tmp",);
  let currentDir: string | null = null;

  beforeEach(async () => {
    posted.length = 0;
    scope.postMessage = (message: unknown,) => {
      posted.push(message as PostedMessage,);
    };

    await mkdir(scratchRoot, { recursive: true, },);
    currentDir = await mkdtemp(join(scratchRoot, prefix,),);
  },);

  afterEach(async () => {
    if (currentDir !== null) { await rm(currentDir, { recursive: true, force: true, },); }
  },);

  afterAll(() => {
    scope.postMessage = originalPostMessage;
    scope.onmessage = originalOnmessage;
  },);

  const fixtureDir = (): string => {
    if (currentDir === null) { throw new Error("useWorkerProtocol fixture dir used outside a test",); }
    return currentDir;
  };

  return {
    posted,
    fixtureDir,
    writeFixture: async (name: string, content: string,) => {
      const path = join(fixtureDir(), name,);
      await writeFile(path, content,);
      return path;
    },
  };
}

/**
 * Wait until the worker posts (or a hard cap passes) — exits at the first
 * post, never a fixed sleep.
 * @param posted - the captured posts
 */
export async function flushPosts(posted: PostedMessage[],): Promise<void> {
  for (let i = 0; i < 5000 && posted.length === 0; i++) {
    await new Promise<void>((resolve,) => setTimeout(resolve, 1,));
  }
}

/**
 * Capture the worker's registered message handler.
 * @returns a dispatch function bound to the handler
 * @throws {Error} when the worker module did not register `onmessage`
 */
export function captureHandler(): (data: unknown,) => void {
  const handler = scope.onmessage;
  if (!handler) { throw new Error("worker did not register globalThis.onmessage",); }
  return (data: unknown,) => handler({ data, },);
}
