import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import { deriveThreadListShelves, partitionThreadList } from "./threadList.ts";

function shell(id: string, snoozedUntil: string | null): EnvironmentThreadShell {
  const thread: Partial<EnvironmentThreadShell> = {
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("env-a"),
    projectId: ProjectId.make("project-a"),
    title: id,
    updatedAt: "2026-04-10T00:00:00.000Z",
    archivedAt: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    snoozedUntil,
  };
  return thread as EnvironmentThreadShell;
}

describe("partitionThreadList", () => {
  it("orders snoozed threads by wake time, missing or invalid wakes first, ties in input order", () => {
    const partition = partitionThreadList({
      threads: [
        shell("late", "2026-04-12T09:00:00.000Z"),
        shell("tie-a", "2026-04-11T09:00:00.000Z"),
        shell("invalid", "not a date"),
        shell("early", "2026-04-10T13:00:00.000Z"),
        shell("tie-b", "2026-04-11T09:00:00.000Z"),
        shell("missing", null),
      ],
      now: "2026-04-10T12:00:00.000Z",
      overrideThread: (thread) => ({ section: "snoozed", thread }),
    });

    expect(partition.snoozedThreads.map((thread) => thread.id)).toEqual([
      "invalid",
      "missing",
      "early",
      "tie-a",
      "tie-b",
      "late",
    ]);
  });

  it("treats grouped threads as a flat list with Working shelf support when ignoreGroups is true", () => {
    const groupA = { id: "g-a", name: "Group A" };
    const groupB = { id: "g-b", name: "Group B" };
    const mk = (
      id: string,
      overrides: Partial<EnvironmentThreadShell>,
    ): EnvironmentThreadShell => ({
      ...shell(id, null),
      ...overrides,
    });
    const threads = [
      mk("a-pinned", {
        group: groupA,
        pinnedAt: "2026-04-10T10:00:00.000Z",
        createdAt: "2026-04-10T10:00:00.000Z",
        updatedAt: "2026-04-10T10:00:00.000Z",
      }),
      mk("a-oldest", {
        group: groupA,
        createdAt: "2026-04-10T08:00:00.000Z",
        updatedAt: "2026-04-10T08:00:00.000Z",
      }),
      mk("b-middle", {
        group: groupB,
        createdAt: "2026-04-10T09:00:00.000Z",
        updatedAt: "2026-04-10T09:00:00.000Z",
      }),
      mk("a-newest", {
        group: groupA,
        createdAt: "2026-04-10T11:00:00.000Z",
        updatedAt: "2026-04-10T11:00:00.000Z",
      }),
      mk("a-working", {
        group: groupA,
        createdAt: "2026-04-10T11:30:00.000Z",
        updatedAt: "2026-04-10T11:30:00.000Z",
      }),
      mk("a-settled-new", {
        group: groupA,
        settledOverride: "settled",
        settledAt: "2026-04-10T11:00:00.000Z",
      }),
      mk("b-settled-mid", {
        group: groupB,
        settledOverride: "settled",
        settledAt: "2026-04-10T10:00:00.000Z",
      }),
      mk("a-settled-old", {
        group: groupA,
        settledOverride: "settled",
        settledAt: "2026-04-10T09:00:00.000Z",
      }),
    ];

    const partition = partitionThreadList({
      threads,
      now: "2026-04-10T12:00:00.000Z",
      workingShelfEnabled: true,
      ignoreGroups: true,
      isWorking: (thread) => thread.id === "a-working",
    });
    const shelves = deriveThreadListShelves({
      workingThreads: partition.workingThreads,
      snoozedThreads: partition.snoozedThreads,
      settledThreads: partition.settledThreads,
      workingShelfExpanded: true,
      snoozedShelfExpanded: true,
      settledShelfExpanded: true,
      workingRouteThreadKey: null,
      parkedRouteThreadKey: null,
      settledLimit: partition.settledThreads.length,
      ignoreGroups: true,
    });

    expect(partition.pinnedThreads.map((thread) => thread.id)).toEqual(["a-pinned"]);
    expect(partition.activeThreads.map((thread) => thread.id)).toEqual([
      "a-newest",
      "b-middle",
      "a-oldest",
    ]);
    expect(partition.workingThreads.map((thread) => thread.id)).toEqual(["a-working"]);
    expect(shelves.renderedSettledThreads.map((thread) => thread.id)).toEqual([
      "a-settled-new",
      "b-settled-mid",
      "a-settled-old",
    ]);
  });
});
