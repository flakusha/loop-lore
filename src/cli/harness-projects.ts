// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Project registry and enrolment wrappers behind `lolo harness projects`.
 * All call existing project-scoped `/api/v1/projects*` routes.
 */
import { call, type HarnessOptions, } from "./harness-client";
import type { HeadlessResult, } from "./headless";

export interface HarnessProjectOptions extends HarnessOptions {
  projectId: string;
}

function projectPath(projectId: string,): string {
  return `/api/v1/projects/${encodeURIComponent(projectId,)}`;
}

export function harnessProjects(options: HarnessOptions = {},): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/projects", options,);
}

export function harnessProject(options: HarnessProjectOptions,): Promise<HeadlessResult<unknown>> {
  return call(projectPath(options.projectId,), options,);
}

export function harnessProjectWorktrees(
  options: HarnessProjectOptions,
): Promise<HeadlessResult<unknown>> {
  return call(`${projectPath(options.projectId,)}/worktrees`, options,);
}

export function harnessProjectWorktree(
  options: HarnessProjectOptions & { ref: string },
): Promise<HeadlessResult<unknown>> {
  return call(
    `${projectPath(options.projectId,)}/worktrees/${encodeURIComponent(options.ref,)}`,
    options,
  );
}

export interface HarnessProjectEnrolOptions extends HarnessProjectOptions {
  instanceId: string;
  caps?: readonly string[];
}

export function harnessProjectEnrol(
  options: HarnessProjectEnrolOptions,
): Promise<HeadlessResult<unknown>> {
  const body: Record<string, unknown> = { instanceId: options.instanceId, };
  if (options.caps !== undefined) { body.caps = options.caps; }
  return call(`${projectPath(options.projectId,)}/enrol`, options, "POST", body,);
}

export function harnessProjectHeartbeat(
  options: HarnessProjectOptions & { instanceId: string },
): Promise<HeadlessResult<unknown>> {
  return call(`${projectPath(options.projectId,)}/heartbeat`, options, "POST", {
    instanceId: options.instanceId,
  },);
}

export function harnessProjectDelete(
  options: HarnessProjectOptions & { instanceId: string },
): Promise<HeadlessResult<unknown>> {
  return call(
    `${projectPath(options.projectId,)}/enrol?instanceId=${encodeURIComponent(options.instanceId,)}`,
    options,
    "DELETE",
  );
}

export function harnessProjectInstances(
  options: HarnessProjectOptions,
): Promise<HeadlessResult<unknown>> {
  return call(`${projectPath(options.projectId,)}/instances`, options,);
}
