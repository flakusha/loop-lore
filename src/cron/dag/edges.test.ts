// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct tests for DAG edge insertion and hydration: persistence + graph/state
 * updates, self-dependency rejection, cycle rejection before any write,
 * policy updates on duplicate edges, and edge-only hydration.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";

import { createTestDb, resetTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { addEdge, hydrateEdges, } from "./edges";
import { DagGraph, } from "./graph";
import { NodeStates, } from "./nodes";

let testDb: TestDb;

beforeAll(async () => {
  testDb = await createTestDb();
},);

afterAll(async () => {
  await testDb.db.destroy();
},);

beforeEach(() => {
  resetTestDb(testDb.sqlite,);
},);

async function edgeRows(): Promise<{ task_id: string; depends_on_task_id: string; on_failure: string }[]> {
  return testDb.db
    .selectFrom("task_dependencies",)
    .select(["task_id", "depends_on_task_id", "on_failure",],)
    .orderBy("task_id",)
    .orderBy("depends_on_task_id",)
    .execute();
}

describe("addEdge", () => {
  test("persists the edge, links the graph, and registers both endpoints", async () => {
    const graph = new DagGraph();
    const states = new NodeStates();

    await addEdge(testDb.db, graph, states, "task-b", "task-a",);

    expect(graph.dependsOn("task-b",),).toEqual(["task-a",],);
    expect(graph.nodes(),).toEqual(["task-a", "task-b",],);
    expect(states.statusFor("task-a",),).toEqual({
      taskId: "task-a",
      state: "blocked",
      lastError: null,
      attempts: 0,
    },);

    expect(states.statusFor("task-b",).state,).toBe("blocked",);
    expect(await edgeRows(),).toEqual([
      { task_id: "task-b", depends_on_task_id: "task-a", on_failure: "skip", },
    ],);
  });

  test("stores and links a custom failure policy", async () => {
    const graph = new DagGraph();
    const states = new NodeStates();

    await addEdge(testDb.db, graph, states, "task-b", "task-a", "retry",);

    expect(await edgeRows(),).toEqual([
      { task_id: "task-b", depends_on_task_id: "task-a", on_failure: "retry", },
    ],);

    expect(graph.skipDependents("task-a", () => false,),).toEqual([],);
  });

  test("links the default skip policy for skip propagation", async () => {
    const graph = new DagGraph();
    const states = new NodeStates();

    await addEdge(testDb.db, graph, states, "task-b", "task-a",);

    expect(graph.skipDependents("task-a", () => false,),).toEqual(["task-b",],);
  });

  test("updates the policy instead of duplicating an existing edge", async () => {
    const graph = new DagGraph();
    const states = new NodeStates();

    await addEdge(testDb.db, graph, states, "task-b", "task-a", "skip",);
    await addEdge(testDb.db, graph, states, "task-b", "task-a", "retry",);

    expect(await edgeRows(),).toEqual([
      { task_id: "task-b", depends_on_task_id: "task-a", on_failure: "retry", },
    ],);

    expect(graph.skipDependents("task-a", () => false,),).toEqual([],);
  });

  test("rejects a self-dependency before touching the graph, states, or table", async () => {
    const graph = new DagGraph();
    const states = new NodeStates();

    await expect(addEdge(testDb.db, graph, states, "task-a", "task-a",),).rejects.toThrow(
      /cannot depend on itself/,
    );

    expect(graph.nodes(),).toEqual([],);
    expect(states.get("task-a",),).toBeUndefined();
    expect(await edgeRows(),).toEqual([],);
  });

  test("rejects a direct cycle before writing", async () => {
    const graph = new DagGraph();
    const states = new NodeStates();

    await addEdge(testDb.db, graph, states, "task-a", "task-b",);
    await expect(addEdge(testDb.db, graph, states, "task-b", "task-a",),).rejects.toThrow(/cycle rejected/,);

    expect(graph.dependsOn("task-b",),).toEqual([],);
    expect(await edgeRows(),).toEqual([
      { task_id: "task-a", depends_on_task_id: "task-b", on_failure: "skip", },
    ],);
  });

  test("rejects a transitive cycle before writing", async () => {
    const graph = new DagGraph();
    const states = new NodeStates();

    await addEdge(testDb.db, graph, states, "task-a", "task-b",);
    await addEdge(testDb.db, graph, states, "task-b", "task-c",);
    await expect(addEdge(testDb.db, graph, states, "task-c", "task-a",),).rejects.toThrow(/cycle rejected/,);

    expect(graph.dependsOn("task-c",),).toEqual([],);
    expect(await edgeRows(),).toHaveLength(2,);
  });
});

describe("hydrateEdges", () => {
  test("links persisted edges and preserves each edge's failure policy", async () => {
    const seedGraph = new DagGraph();
    const seedStates = new NodeStates();
    await addEdge(testDb.db, seedGraph, seedStates, "task-b", "task-a", "skip",);
    await addEdge(testDb.db, seedGraph, seedStates, "task-c", "task-a", "retry",);

    const graph = new DagGraph();
    const states = new NodeStates();
    await hydrateEdges(testDb.db, graph, states,);

    expect(graph.dependsOn("task-b",),).toEqual(["task-a",],);
    expect(graph.dependsOn("task-c",),).toEqual(["task-a",],);
    expect(graph.nodes(),).toEqual(["task-a", "task-b", "task-c",],);
    expect(graph.skipDependents("task-a", () => false,),).toEqual(["task-b",],);
    expect(states.statusFor("task-b",).state,).toBe("blocked",);
  });

  test("registers endpoints as fresh blocked nodes without restoring execution state", async () => {
    await testDb.db
      .insertInto("task_dependencies",)
      .values({ task_id: "task-x", depends_on_task_id: "task-y", on_failure: "skip", },)
      .execute();

    const graph = new DagGraph();
    const states = new NodeStates();
    await hydrateEdges(testDb.db, graph, states,);

    expect(graph.dependsOn("task-x",),).toEqual(["task-y",],);
    expect(states.statusFor("task-x",),).toEqual({
      taskId: "task-x",
      state: "blocked",
      lastError: null,
      attempts: 0,
    },);

    expect(states.statusFor("task-y",),).toEqual({
      taskId: "task-y",
      state: "blocked",
      lastError: null,
      attempts: 0,
    },);
  });

  test("leaves the graph and states empty when no edges are stored", async () => {
    const graph = new DagGraph();
    const states = new NodeStates();

    await hydrateEdges(testDb.db, graph, states,);

    expect(graph.nodes(),).toEqual([],);
    expect(states.get("task-a",),).toBeUndefined();
  });
});
