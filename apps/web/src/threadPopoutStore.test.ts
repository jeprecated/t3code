import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { shallow } from "zustand/shallow";

import { DraftId } from "./composerDraftStore";
import { resolveThreadOwnerGroup, type ThreadOwnerLineage } from "./state/entities";
import { selectGroupPopoutDraftIds } from "./threadPopoutActions";
import {
  activePopoutThreadKey,
  activePopoutThreadRef,
  addGroupToPopout,
  clearPersistedPopouts,
  closeAllThreadPopouts,
  closeGroupPopoutWindow,
  closeThreadPopout,
  cycleGroupPopoutRecentTarget,
  findAnyGroupPopout,
  findGroupPopout,
  findSingleThreadPopout,
  findSnoozedGroupPopout,
  findSnoozedSingleThreadPopout,
  hydratePendingPopoutRestores,
  isGroupPoppedOut,
  isSingleThreadPoppedOut,
  isThreadPoppedOut,
  navigateGroupPopoutHistory,
  readPersistedPopouts,
  removeGroupFromPopout,
  restoreThreadPopout,
  setGroupPopoutGrouped,
  setGroupPopoutTarget,
  setSnoozedPopoutUntil,
  settlePendingPopoutRestore,
  showThreadPopoutCitation,
  snoozeGroupPopoutWindow,
  snoozePopoutByKey,
  snoozeThreadPopout,
  threadPopoutWindow,
  useThreadPopoutStore,
  type GroupThreadPopout,
  type SingleThreadPopout,
} from "./threadPopoutStore";

const envId = EnvironmentId.make("env-1");
const threadA = scopeThreadRef(envId, ThreadId.make("thread-a"));
const threadB = scopeThreadRef(envId, ThreadId.make("thread-b"));
const threadC = scopeThreadRef(envId, ThreadId.make("thread-c"));
const draftThreadRef = scopeThreadRef(envId, ThreadId.make("draft-thread-1"));
const draftId = DraftId.make("draft-1");
const groupOne: ThreadGroup = { id: "group-1", name: "Hill Climb" };
const groupTwo: ThreadGroup = { id: "group-2", name: "3D Printing" };
const groupThree: ThreadGroup = { id: "group-3", name: "Scheduled Jobs" };

function makeFakeWindow(): Window {
  return {
    closed: false,
    close: vi.fn(),
    document: { hasFocus: () => false },
  } as unknown as Window;
}

function makeSinglePopout(ref = threadA): SingleThreadPopout {
  return {
    kind: "thread",
    key: scopedThreadKey(ref),
    name: `t3-thread-popout:${ref.threadId}`,
    threadRef: ref,
    window: makeFakeWindow(),
    chat: {} as HTMLElement,
    popups: {} as HTMLElement,
    ChatView: (() => null) as unknown as SingleThreadPopout["ChatView"],
    stopMirroringStyles: vi.fn(),
  };
}

function makeGroupPopout(
  options: {
    readonly key?: string;
    readonly groups?: ReadonlyArray<ThreadGroup>;
    readonly activeTarget?: GroupThreadPopout["activeTarget"];
  } = {},
): GroupThreadPopout {
  const initialTarget = options.activeTarget ?? { kind: "server", threadRef: threadA };
  return {
    kind: "group",
    key: options.key ?? "thread-groups:1",
    name: `t3-group-popout:${options.key ?? "1"}`,
    groups: options.groups ?? [groupOne],
    activeTarget: initialTarget,
    history: initialTarget ? [initialTarget] : [],
    historyIndex: initialTarget ? 0 : -1,
    recentTargets: initialTarget ? [initialTarget] : [],
    groupByGroups: true,
    isFullscreen: false,
    window: makeFakeWindow(),
    chat: {} as HTMLElement,
    popups: {} as HTMLElement,
    ChatView: (() => null) as unknown as GroupThreadPopout["ChatView"],
    GroupPopoutSidebar: (() => null) as unknown as GroupThreadPopout["GroupPopoutSidebar"],
    stopMirroringStyles: vi.fn(),
  };
}

const citationFor = (ref = threadA): AssistantCitation => ({
  version: 1,
  environmentId: ref.environmentId,
  threadId: ref.threadId,
  messageId: MessageId.make("msg-1"),
  text: "quoted text",
  start: 0,
  end: 11,
  prefix: "",
  suffix: "",
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearPersistedPopouts();
  useThreadPopoutStore.setState({
    popouts: [],
    pendingRestore: [],
    citations: {},
    workingKey: null,
  });
});

describe("threadPopoutStore group ownership", () => {
  it("tracks canonical ownership across draft targets, server target switches, and close", () => {
    const groupPopout = makeGroupPopout({
      activeTarget: { kind: "draft", draftId, threadRef: draftThreadRef },
    });
    useThreadPopoutStore.setState({ popouts: [groupPopout], citations: {}, workingKey: null });

    expect(activePopoutThreadRef(groupPopout)).toEqual(draftThreadRef);
    expect(isThreadPoppedOut(draftThreadRef)).toBe(true);
    expect(threadPopoutWindow(draftThreadRef)).toBe(groupPopout.window);
    expect(isSingleThreadPoppedOut(draftThreadRef)).toBe(false);
    expect(isThreadPoppedOut(threadA)).toBe(false);

    setGroupPopoutTarget(groupPopout.key, { kind: "server", threadRef: threadA });
    expect(isThreadPoppedOut(draftThreadRef)).toBe(false);
    expect(isThreadPoppedOut(threadA)).toBe(true);
    expect(threadPopoutWindow(threadA)).toBe(groupPopout.window);

    showThreadPopoutCitation(threadA, { citation: citationFor(threadA), activation: "act-a" });
    setGroupPopoutTarget(groupPopout.key, { kind: "server", threadRef: threadB });
    expect(isThreadPoppedOut(threadA)).toBe(false);
    expect(useThreadPopoutStore.getState().citations[scopedThreadKey(threadA)]).toBeUndefined();
    expect(isThreadPoppedOut(threadB)).toBe(true);

    showThreadPopoutCitation(threadB, { citation: citationFor(threadB), activation: "act-b" });
    closeGroupPopoutWindow(groupPopout.key);
    expect(isThreadPoppedOut(threadB)).toBe(false);
    expect(useThreadPopoutStore.getState().citations[scopedThreadKey(threadB)]).toBeUndefined();
    expect(useThreadPopoutStore.getState().popouts).toHaveLength(0);
  });

  it("gives a standalone pop-out precedence over a group pop-out pointing at the same thread", () => {
    const groupPopout = makeGroupPopout({ activeTarget: { kind: "server", threadRef: threadA } });
    const singlePopout = makeSinglePopout(threadA);
    useThreadPopoutStore.setState({
      popouts: [groupPopout, singlePopout],
      citations: {},
      workingKey: null,
    });

    expect(findSingleThreadPopout(threadA)).toBe(singlePopout);
    expect(isSingleThreadPoppedOut(threadA)).toBe(true);
    expect(threadPopoutWindow(threadA)).toBe(singlePopout.window);

    showThreadPopoutCitation(threadA, { citation: citationFor(threadA), activation: "act-1" });
    closeThreadPopout(threadA);

    expect(findSingleThreadPopout(threadA)).toBeUndefined();
    expect(isThreadPoppedOut(threadA)).toBe(true);
    expect(threadPopoutWindow(threadA)).toBe(groupPopout.window);
    expect(useThreadPopoutStore.getState().citations[scopedThreadKey(threadA)]?.activation).toBe(
      "act-1",
    );
  });

  it("moves groups atomically between pop-out windows without double-mounting and keeps remaining groups open", () => {
    const win1 = makeGroupPopout({
      key: "thread-groups:1",
      groups: [groupOne, groupTwo],
      activeTarget: { kind: "server", threadRef: threadB },
    });
    const win2 = makeGroupPopout({
      key: "thread-groups:2",
      groups: [groupThree],
      activeTarget: { kind: "server", threadRef: threadC },
    });
    useThreadPopoutStore.setState({ popouts: [win1, win2], citations: {}, workingKey: win1.key });

    const keyB = scopedThreadKey(threadB);
    const ownersObservedDuringTransfer: number[] = [];
    const unsubscribe = useThreadPopoutStore.subscribe((state) => {
      ownersObservedDuringTransfer.push(
        state.popouts.filter((popout) => activePopoutThreadKey(popout) === keyB).length,
      );
    });

    // Moving groupTwo while active in multi-group win1 into win2 switches win1 atomically so threadB is never double-owned.
    expect(
      addGroupToPopout(win2.key, groupTwo, {
        target: { kind: "server", threadRef: threadB },
        sourceNextTarget: { kind: "server", threadRef: threadA },
      }),
    ).toBe(true);
    unsubscribe();
    expect(ownersObservedDuringTransfer).toEqual([1]);
    expect(useThreadPopoutStore.getState().popouts).toHaveLength(2);
    expect(findGroupPopout(groupOne.id)?.key).toBe(win1.key);
    expect(findGroupPopout(groupTwo.id)?.key).toBe(win2.key);
    expect(threadPopoutWindow(threadA)).toBe(win1.window);
    expect(threadPopoutWindow(threadB)).toBe(win2.window);
    expect(win1.window.close).not.toHaveBeenCalled();

    // Toggling flat vs grouped sidebar mode stays isolated per window.
    setGroupPopoutGrouped(win2.key, false);
    expect(findGroupPopout(groupOne.id)?.groupByGroups).toBe(true);
    expect(findGroupPopout(groupTwo.id)?.groupByGroups).toBe(false);

    // Moving the last remaining group out of win1 into win2 closes win1 atomically.
    expect(
      addGroupToPopout(win2.key, groupOne, { target: { kind: "server", threadRef: threadA } }),
    ).toBe(true);
    expect(useThreadPopoutStore.getState().popouts).toHaveLength(1);
    expect(win1.window.close).toHaveBeenCalledOnce();
    expect(useThreadPopoutStore.getState().workingKey).toBeNull();
    expect(threadPopoutWindow(threadA)).toBe(win2.window);

    // Removing groupOne keeps win2 open with groupThree and groupTwo and switches activeTarget synchronously.
    removeGroupFromPopout(win2.key, groupOne.id, { kind: "server", threadRef: threadB });
    expect(useThreadPopoutStore.getState().popouts).toHaveLength(1);
    expect(findGroupPopout(groupOne.id)).toBeUndefined();
    expect(isThreadPoppedOut(threadA)).toBe(false);
    expect(threadPopoutWindow(threadB)).toBe(win2.window);

    // Removing the remaining groups closes win2 on the last removal.
    removeGroupFromPopout(win2.key, groupTwo.id, { kind: "server", threadRef: threadC });
    expect(win2.window.close).not.toHaveBeenCalled();
    removeGroupFromPopout(win2.key, groupThree.id);
    expect(useThreadPopoutStore.getState().popouts).toHaveLength(0);
    expect(win2.window.close).toHaveBeenCalledOnce();
  });

  it("returns shallow-equal draft snapshots for non-empty unsent group drafts", () => {
    const draftsByKey = {
      "draft-1": {
        environmentId: envId,
        projectId: ProjectId.make("project-1"),
        threadId: ThreadId.make("draft-thread-1"),
        createdAt: "2026-01-01T00:00:00Z",
        group: groupOne,
        promotedTo: null,
      },
      "draft-2": {
        environmentId: envId,
        projectId: ProjectId.make("project-1"),
        threadId: ThreadId.make("draft-thread-2"),
        createdAt: "2026-01-02T00:00:00Z",
        group: groupTwo,
        promotedTo: null,
      },
      "draft-promoted": {
        environmentId: envId,
        projectId: ProjectId.make("project-1"),
        threadId: ThreadId.make("draft-thread-3"),
        createdAt: "2026-01-03T00:00:00Z",
        group: groupOne,
        promotedTo: threadA,
      },
    };

    const first = selectGroupPopoutDraftIds(draftsByKey, [groupOne.id, groupTwo.id]);
    const second = selectGroupPopoutDraftIds(draftsByKey, [groupOne.id, groupTwo.id]);
    expect(first).toEqual([DraftId.make("draft-2"), DraftId.make("draft-1")]);
    expect(shallow(first, second)).toBe(true);
  });

  it("navigates per-window back/forward history and recent targets while skipping stale entries and rewriting promoted drafts", () => {
    const win = makeGroupPopout({
      key: "thread-groups:history",
      groups: [groupOne],
      activeTarget: { kind: "server", threadRef: threadA },
    });
    useThreadPopoutStore.setState({ popouts: [win], citations: {}, workingKey: win.key });

    setGroupPopoutTarget(win.key, { kind: "server", threadRef: threadB });
    setGroupPopoutTarget(win.key, { kind: "draft", draftId, threadRef: draftThreadRef });
    // Draft promotion replaces the draft entry in place rather than pushing a duplicate history step.
    setGroupPopoutTarget(win.key, { kind: "server", threadRef: threadC }, { replace: true });

    const valid = (target: GroupThreadPopout["activeTarget"]) => target;
    expect(navigateGroupPopoutHistory(win.key, -1, valid)).toEqual({
      kind: "server",
      threadRef: threadB,
    });
    expect(navigateGroupPopoutHistory(win.key, -1, valid)).toEqual({
      kind: "server",
      threadRef: threadA,
    });
    expect(navigateGroupPopoutHistory(win.key, -1, valid)).toBeNull();

    // Forward skips stale threadB and lands directly on promoted threadC.
    expect(
      navigateGroupPopoutHistory(win.key, 1, (target) =>
        target.kind === "server" && scopedThreadKey(target.threadRef) === scopedThreadKey(threadB)
          ? null
          : target,
      ),
    ).toEqual({ kind: "server", threadRef: threadC });
    expect(navigateGroupPopoutHistory(win.key, 1, valid)).toBeNull();

    // Recent-target cycling flips between threadC and threadA while skipping stale threadB.
    expect(
      cycleGroupPopoutRecentTarget(win.key, 1, (target) =>
        target.kind === "server" && scopedThreadKey(target.threadRef) === scopedThreadKey(threadB)
          ? null
          : target,
      ),
    ).toEqual({ kind: "server", threadRef: threadA });
  });

  it("persists open pop-out windows across host unmount/restart and removes them on explicit close", () => {
    const storage = new Map<string, string>();
    const listeners = new Map<string, Array<() => void>>();
    vi.stubGlobal("window", {
      desktopBridge: {
        allowThreadPopout: vi.fn(async () => {}),
        revealThreadPopout: vi.fn(async () => {}),
      },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
      addEventListener: (event: string, fn: () => void) => {
        const list = listeners.get(event) ?? [];
        list.push(fn);
        listeners.set(event, list);
      },
    });

    const groupWin = makeGroupPopout({
      key: "thread-groups:persist",
      groups: [groupOne],
      activeTarget: { kind: "server", threadRef: threadA },
    });
    const singleWin = makeSinglePopout(threadC);
    useThreadPopoutStore.setState({
      popouts: [groupWin, singleWin],
      pendingRestore: [],
      citations: {},
      workingKey: groupWin.key,
    });

    // Adding a second group, switching active thread, and toggling flat mode all persist.
    expect(
      addGroupToPopout(groupWin.key, groupTwo, { target: { kind: "server", threadRef: threadB } }),
    ).toBe(true);
    setGroupPopoutGrouped(groupWin.key, false);

    expect(readPersistedPopouts()).toEqual([
      {
        kind: "group",
        groups: [groupOne, groupTwo],
        groupByGroups: false,
        activeThread: { environmentId: envId, threadId: threadB.threadId },
      },
      {
        kind: "thread",
        environmentId: envId,
        threadId: threadC.threadId,
      },
    ]);

    // Host unmount closes live windows WITHOUT wiping persisted state so restart restores them.
    closeAllThreadPopouts();
    expect(useThreadPopoutStore.getState().popouts).toHaveLength(0);
    expect(readPersistedPopouts()).toHaveLength(2);

    // Next startup hydrates pendingRestore from storage.
    const hydrated = hydratePendingPopoutRestores();
    expect(hydrated).toHaveLength(2);
    expect(useThreadPopoutStore.getState().pendingRestore).toHaveLength(2);

    // Pruning an obsolete entry removes only that entry from pendingRestore and storage.
    settlePendingPopoutRestore(hydrated[1]!);
    expect(readPersistedPopouts()).toHaveLength(1);

    // Reopening the group window and explicitly closing it clears storage completely.
    const restoredWin = makeGroupPopout({
      key: "thread-groups:restored",
      groups: [groupOne, groupTwo],
      activeTarget: { kind: "server", threadRef: threadB },
    });
    useThreadPopoutStore.setState({
      popouts: [restoredWin],
      pendingRestore: [],
      citations: {},
      workingKey: null,
    });
    closeGroupPopoutWindow(restoredWin.key);
    expect(readPersistedPopouts()).toEqual([]);
  });

  it("reports cancelled when host unmount interrupts an in-flight restore and preserves activeDraftId", async () => {
    const storage = new Map<string, string>();
    const allowDeferred = Promise.withResolvers<void>();
    vi.stubGlobal("window", {
      desktopBridge: {
        allowThreadPopout: vi.fn(() => allowDeferred.promise),
        revealThreadPopout: vi.fn(async () => {}),
      },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
      addEventListener: vi.fn(),
    });

    const draftWin = makeGroupPopout({
      key: "thread-groups:draft-persist",
      groups: [groupOne],
      activeTarget: { kind: "draft", draftId, threadRef: draftThreadRef },
    });
    useThreadPopoutStore.setState({
      popouts: [draftWin],
      pendingRestore: [],
      citations: {},
      workingKey: null,
    });
    setGroupPopoutGrouped(draftWin.key, false);
    expect(readPersistedPopouts()).toEqual([
      {
        kind: "group",
        groups: [groupOne],
        groupByGroups: false,
        activeThread: null,
        activeDraftId: draftId,
      },
    ]);

    const restorePromise = restoreThreadPopout(threadA, async () => ({
      ChatView: (() => null) as never,
      ensurePierreIconSprite: vi.fn(),
    }));
    closeAllThreadPopouts();
    allowDeferred.resolve();
    expect(await restorePromise).toBe("cancelled");
    expect(readPersistedPopouts()).toHaveLength(1);
  });

  it("resolves owning thread group across listed, nested, shell-less, side-chat, and delegated ancestors", () => {
    const parentRef = scopeThreadRef(envId, ThreadId.make("parent-1"));
    const childRef = scopeThreadRef(envId, ThreadId.make("subagent-1"));
    const grandChildRef = scopeThreadRef(envId, ThreadId.make("subagent-2"));
    const omittedChildRef = scopeThreadRef(envId, ThreadId.make("subagent-idle"));
    const sideChatRef = scopeThreadRef(envId, ThreadId.make("sidechat-1"));
    const remoteEnvId = EnvironmentId.make("env-remote");
    const delegatedRef = scopeThreadRef(remoteEnvId, ThreadId.make("remote-task-1"));
    const cycleA = scopeThreadRef(envId, ThreadId.make("cycle-a"));
    const cycleB = scopeThreadRef(envId, ThreadId.make("cycle-b"));

    const shells = new Map<string, ThreadOwnerLineage>([
      [
        scopedThreadKey(parentRef),
        {
          environmentId: envId,
          group: groupOne,
          lineage: { parentThreadId: null, relationshipToParent: null, sideChat: false },
          archivedAt: null,
        },
      ],
      [
        scopedThreadKey(childRef),
        {
          environmentId: envId,
          group: null,
          lineage: {
            parentThreadId: parentRef.threadId,
            relationshipToParent: "subagent",
            sideChat: false,
          },
          archivedAt: null,
        },
      ],
      [
        scopedThreadKey(grandChildRef),
        {
          environmentId: envId,
          group: null,
          lineage: {
            parentThreadId: childRef.threadId,
            relationshipToParent: "subagent",
            sideChat: false,
          },
          archivedAt: null,
        },
      ],
      [
        scopedThreadKey(sideChatRef),
        {
          environmentId: envId,
          group: null,
          lineage: {
            parentThreadId: childRef.threadId,
            relationshipToParent: null,
            sideChat: true,
          },
          archivedAt: null,
        },
      ],
      [
        scopedThreadKey(delegatedRef),
        {
          environmentId: remoteEnvId,
          group: null,
          lineage: { parentThreadId: null, relationshipToParent: null, sideChat: false },
          delegatedFrom: parentRef,
          archivedAt: null,
        },
      ],
      [
        scopedThreadKey(cycleA),
        {
          environmentId: envId,
          group: null,
          lineage: {
            parentThreadId: cycleB.threadId,
            relationshipToParent: "subagent",
            sideChat: false,
          },
          archivedAt: null,
        },
      ],
      [
        scopedThreadKey(cycleB),
        {
          environmentId: envId,
          group: null,
          lineage: {
            parentThreadId: cycleA.threadId,
            relationshipToParent: "subagent",
            sideChat: false,
          },
          archivedAt: null,
        },
      ],
    ]);

    const fallbackDetails = new Map<string, ThreadOwnerLineage>([
      [
        scopedThreadKey(omittedChildRef),
        {
          environmentId: envId,
          group: null,
          lineage: {
            parentThreadId: parentRef.threadId,
            relationshipToParent: "subagent",
            sideChat: false,
          },
        },
      ],
    ]);

    const readShell = (target: typeof parentRef) => shells.get(scopedThreadKey(target)) ?? null;
    const readFallback = (target: typeof parentRef) =>
      fallbackDetails.get(scopedThreadKey(target)) ?? null;

    expect(resolveThreadOwnerGroup(parentRef, readShell, readFallback)).toEqual(groupOne);
    expect(resolveThreadOwnerGroup(childRef, readShell, readFallback)).toEqual(groupOne);
    expect(resolveThreadOwnerGroup(grandChildRef, readShell, readFallback)).toEqual(groupOne);
    expect(resolveThreadOwnerGroup(omittedChildRef, readShell, readFallback)).toEqual(groupOne);
    expect(resolveThreadOwnerGroup(sideChatRef, readShell, readFallback)).toEqual(groupOne);
    expect(resolveThreadOwnerGroup(delegatedRef, readShell, readFallback)).toEqual(groupOne);
    expect(resolveThreadOwnerGroup(cycleA, readShell, readFallback)).toBeNull();
  });

  it("snoozes open pop-out windows while keeping ownership, persists snoozed state across restart, and supports group/close mutations while snoozed", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("window", {
      desktopBridge: {
        allowThreadPopout: vi.fn(async () => {}),
        revealThreadPopout: vi.fn(async () => {}),
      },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
      addEventListener: vi.fn(),
    });

    const groupWin = makeGroupPopout({
      key: "thread-groups:snooze-1",
      groups: [groupOne, groupTwo],
      activeTarget: { kind: "server", threadRef: threadA },
    });
    const singleWin = makeSinglePopout(threadC);
    useThreadPopoutStore.setState({
      popouts: [groupWin, singleWin],
      snoozedPopouts: [],
      pendingRestore: [],
      citations: {},
      workingKey: groupWin.key,
    });
    setGroupPopoutGrouped(groupWin.key, false);

    // Snoozing closes the native windows, clears workingKey, and keeps both groups and thread owned.
    expect(snoozeGroupPopoutWindow(groupWin.key)).toBe(true);
    expect(groupWin.stopMirroringStyles).toHaveBeenCalledTimes(1);
    expect(groupWin.window.close).toHaveBeenCalledTimes(1);
    expect(useThreadPopoutStore.getState().workingKey).toBeNull();
    expect(findGroupPopout(groupOne.id)).toBeUndefined();
    expect(findSnoozedGroupPopout(groupOne.id)?.groupByGroups).toBe(false);
    expect(isGroupPoppedOut(groupOne.id)).toBe(true);
    expect(isGroupPoppedOut(groupTwo.id)).toBe(true);
    expect(isThreadPoppedOut(threadA)).toBe(true);
    expect(threadPopoutWindow(threadA)).toBeUndefined();

    expect(snoozeThreadPopout(threadC)).toBe(true);
    expect(singleWin.stopMirroringStyles).toHaveBeenCalledTimes(1);
    expect(singleWin.window.close).toHaveBeenCalledTimes(1);
    expect(findSingleThreadPopout(threadC)).toBeUndefined();
    expect(findSnoozedSingleThreadPopout(threadC)).toBeDefined();
    expect(isSingleThreadPoppedOut(threadC)).toBe(true);
    expect(isThreadPoppedOut(threadC)).toBe(true);
    expect(threadPopoutWindow(threadC)).toBeUndefined();

    // Snoozed entries persist with snoozed: true and hydrate back into snoozedPopouts (not pendingRestore).
    expect(readPersistedPopouts()).toEqual([
      {
        kind: "group",
        groups: [groupOne, groupTwo],
        groupByGroups: false,
        activeThread: { environmentId: envId, threadId: threadA.threadId },
        snoozed: true,
      },
      {
        kind: "thread",
        environmentId: envId,
        threadId: threadC.threadId,
        snoozed: true,
      },
    ]);

    closeAllThreadPopouts();
    expect(useThreadPopoutStore.getState().snoozedPopouts).toHaveLength(0);
    const pending = hydratePendingPopoutRestores();
    expect(pending).toHaveLength(0);
    expect(useThreadPopoutStore.getState().snoozedPopouts).toHaveLength(2);
    expect(isGroupPoppedOut(groupOne.id)).toBe(true);
    expect(isSingleThreadPoppedOut(threadC)).toBe(true);

    // Returning one group from a snoozed multi-group window keeps the remaining group snoozed.
    const hydratedGroup = findAnyGroupPopout(groupOne.id)!;
    removeGroupFromPopout(hydratedGroup.key, groupOne.id, { kind: "server", threadRef: threadB });
    expect(isGroupPoppedOut(groupOne.id)).toBe(false);
    expect(isGroupPoppedOut(groupTwo.id)).toBe(true);
    expect(findSnoozedGroupPopout(groupTwo.id)?.activeTarget).toEqual({
      kind: "server",
      threadRef: threadB,
    });

    // Adding a group to a snoozed window keeps it snoozed without throwing or revealing.
    expect(addGroupToPopout(hydratedGroup.key, groupOne)).toBe(true);
    expect(findSnoozedGroupPopout(groupOne.id)?.key).toBe(hydratedGroup.key);

    // Closing snoozed pop-outs removes them from both store and localStorage.
    closeGroupPopoutWindow(hydratedGroup.key);
    closeThreadPopout(threadC);
    expect(useThreadPopoutStore.getState().snoozedPopouts).toHaveLength(0);
    expect(readPersistedPopouts()).toEqual([]);

    // Snoozing a non-existent key returns false cleanly.
    expect(snoozePopoutByKey("missing")).toBe(false);
  });

  it("persists timed window snoozeUntil, allows updating/clearing it, and auto-promotes elapsed snoozes on startup", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("window", {
      desktopBridge: {
        allowThreadPopout: vi.fn(async () => {}),
        revealThreadPopout: vi.fn(async () => {}),
      },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
      addEventListener: vi.fn(),
    });

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));
    try {
      const futureIso = "2026-06-01T13:00:00.000Z";
      const pastIso = "2026-06-01T11:59:00.000Z";

      const groupWin = makeGroupPopout({
        key: "thread-groups:timed-1",
        groups: [groupOne],
        activeTarget: { kind: "server", threadRef: threadA },
      });
      const singleWin = makeSinglePopout(threadC);
      useThreadPopoutStore.setState({
        popouts: [groupWin, singleWin],
        snoozedPopouts: [],
        pendingRestore: [],
        citations: {},
        workingKey: null,
      });

      expect(snoozeGroupPopoutWindow(groupWin.key, futureIso)).toBe(true);
      expect(snoozeThreadPopout(threadC, pastIso)).toBe(true);
      expect(findSnoozedGroupPopout(groupOne.id)?.snoozedUntil).toBe(futureIso);
      expect(findSnoozedSingleThreadPopout(threadC)?.snoozedUntil).toBe(pastIso);

      // Updating the wake time updates both store and persisted storage.
      const laterIso = "2026-06-01T14:00:00.000Z";
      expect(setSnoozedPopoutUntil(groupWin.key, laterIso)).toBe(true);
      expect(findSnoozedGroupPopout(groupOne.id)?.snoozedUntil).toBe(laterIso);

      // On restart: future snooze stays in snoozedPopouts; elapsed snooze moves to pendingRestore!
      closeAllThreadPopouts();
      const pending = hydratePendingPopoutRestores();
      expect(pending).toEqual([
        {
          kind: "thread",
          environmentId: envId,
          threadId: threadC.threadId,
        },
      ]);
      expect(useThreadPopoutStore.getState().snoozedPopouts).toHaveLength(1);
      expect(findSnoozedGroupPopout(groupOne.id)?.snoozedUntil).toBe(laterIso);

      // Clearing snoozedUntil switches the window back to indefinite manual wake.
      const hydratedGroup = findSnoozedGroupPopout(groupOne.id)!;
      expect(setSnoozedPopoutUntil(hydratedGroup.key, null)).toBe(true);
      expect(findSnoozedGroupPopout(groupOne.id)?.snoozedUntil).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
