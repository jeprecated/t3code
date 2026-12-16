import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import type { ScopedThreadRef, ThreadGroup } from "@t3tools/contracts";
import { useRouter, type AnyRouter } from "@tanstack/react-router";
import { type M, msg } from "gt-react";

import { toastManager } from "./components/ui/toast";
import { DraftId, useComposerDraftStore } from "./composerDraftStore";
import { useOwnerWindow } from "./lib/ownerWindow";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { readDelegatedUnderParent, readThreadShell, readThreadShells } from "./state/entities";
import { environmentThreadShells } from "./state/threads";
import {
  activePopoutThreadKey,
  addGroupToPopout,
  closeGroupPopoutWindow,
  closeThreadPopout,
  findGroupPopout,
  findGroupPopoutByKey,
  findSingleThreadPopout,
  openGroupPopout,
  openThreadPopout,
  removeGroupFromPopout,
  revealGroupPopout,
  setGroupPopoutTarget,
  unwrapMainRouter,
  useThreadPopoutStore,
  type GroupPopoutTarget,
} from "./threadPopoutStore";
import { buildThreadRouteParams } from "./threadRoutes";

/** Human-readable label for a group pop-out window across window titles and menus. */
export function formatGroupPopoutLabel(groups: ReadonlyArray<Pick<ThreadGroup, "name">>): string {
  if (groups.length === 0) return "";
  if (groups.length === 1) return groups[0]!.name;
  if (groups.length === 2) return `${groups[0]!.name}, ${groups[1]!.name}`;
  return `${groups[0]!.name}, ${groups[1]!.name} +${groups.length - 2}`;
}

/** Opens the thread in its own window. A failure leaves the thread where it is and says so. */
export function popOutThread(threadRef: ScopedThreadRef, m: M): void {
  const reportFailure = (error?: unknown) => {
    toastManager.add({
      type: "error",
      title: m(msg("Could not open the thread window")),
      ...(error instanceof Error ? { description: error.message } : {}),
    });
  };
  void openThreadPopout(threadRef, () => import("./components/threadPopoutChat")).then((opened) => {
    if (!opened) reportFailure();
  }, reportFailure);
}

/** Opens a thread group in its own window with a group-locked sidebar. */
export function popOutThreadGroup(
  group: ThreadGroup,
  initialTarget: GroupPopoutTarget | null,
  m: M,
): void {
  const reportFailure = (error?: unknown) => {
    toastManager.add({
      type: "error",
      title: m(msg("Could not open the group window")),
      ...(error instanceof Error ? { description: error.message } : {}),
    });
  };
  void openGroupPopout(group, initialTarget, () => import("./components/threadPopoutGroup")).then(
    (opened) => {
      if (!opened) reportFailure();
    },
    reportFailure,
  );
}

/**
 * Selects sorted unsent draft IDs belonging to any group in `groupIds`. Returning primitive IDs
 * keeps Zustand's `useShallow` snapshot stable across store reads.
 */
export function selectGroupPopoutDraftIds(
  draftThreadsByThreadKey: Readonly<
    Record<
      string,
      {
        readonly promotedTo?: unknown;
        readonly group?: { readonly id: string } | null;
        readonly createdAt: string;
      }
    >
  >,
  groupIds: readonly string[],
): DraftId[] {
  const groupIdSet = new Set(groupIds);
  const entries: Array<{ readonly draftId: DraftId; readonly createdAt: string }> = [];
  for (const [key, session] of Object.entries(draftThreadsByThreadKey)) {
    if (session.promotedTo == null && session.group && groupIdSet.has(session.group.id)) {
      entries.push({ draftId: DraftId.make(key), createdAt: session.createdAt });
    }
  }
  entries.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  return entries.map(({ draftId }) => draftId);
}

function targetBelongsToGroup(target: GroupPopoutTarget | null, groupId: string): boolean {
  if (target === null) return false;
  if (target.kind === "draft") {
    const store = useComposerDraftStore.getState();
    const session = store.getDraftSession(target.draftId);
    if (session) return session.group?.id === groupId;
    const redirect = store.getPromotedDraftRedirect(target.draftId);
    if (redirect) return readThreadShell(redirect)?.group?.id === groupId;
  }
  return readThreadShell(target.threadRef)?.group?.id === groupId;
}

function pickReplacementTargetForGroups(
  groupIds: readonly string[],
  options?: { readonly excludeThreadKey?: string; readonly preferredGroupId?: string },
): GroupPopoutTarget | null {
  if (groupIds.length === 0) return null;
  const groupIdSet = new Set(groupIds);
  const hiddenKeys = appAtomRegistry.get(environmentThreadShells.hiddenThreadKeysAtom);
  const visible = filterVisibleThreadListThreads(readThreadShells(), {
    delegatedUnderParent: readDelegatedUnderParent(),
  });
  const candidates = visible.filter((thread) => {
    const candidateRef = scopeThreadRef(thread.environmentId, thread.id);
    return (
      thread.group != null &&
      groupIdSet.has(thread.group.id) &&
      thread.deletedAt == null &&
      !hiddenKeys.has(threadKey(candidateRef)) &&
      (options?.excludeThreadKey === undefined ||
        scopedThreadKey(candidateRef) !== options.excludeThreadKey)
    );
  });
  const orderedGroups =
    options?.preferredGroupId && groupIdSet.has(options.preferredGroupId)
      ? [options.preferredGroupId, ...groupIds.filter((id) => id !== options.preferredGroupId)]
      : groupIds;
  for (const groupId of orderedGroups) {
    const inGroup = candidates.filter((thread) => thread.group?.id === groupId);
    const next =
      inGroup.find(
        (thread) =>
          thread.settledOverride !== "settled" &&
          !findSingleThreadPopout(scopeThreadRef(thread.environmentId, thread.id)),
      ) ??
      inGroup.find((thread) => thread.settledOverride !== "settled") ??
      inGroup[0];
    if (next) {
      return { kind: "server", threadRef: scopeThreadRef(next.environmentId, next.id) };
    }
  }
  const draftsByKey = useComposerDraftStore.getState().draftThreadsByThreadKey;
  for (const groupId of orderedGroups) {
    const nextDraft = selectGroupPopoutDraftIds(draftsByKey, [groupId])
      .map((draftId) => {
        const session = draftsByKey[draftId];
        if (!session) return null;
        const draftThreadRef = scopeThreadRef(session.environmentId, session.threadId);
        if (
          hiddenKeys.has(threadKey(draftThreadRef)) ||
          (options?.excludeThreadKey !== undefined &&
            scopedThreadKey(draftThreadRef) === options.excludeThreadKey)
        ) {
          return null;
        }
        return { kind: "draft" as const, draftId, threadRef: draftThreadRef };
      })
      .find((entry) => entry !== null);
    if (nextDraft) return nextDraft;
  }
  return null;
}

/**
 * Adds `group` to an existing group pop-out window (moving it atomically from any other group
 * pop-out that owns it without double-mounting its active thread).
 */
export function addGroupToPopoutWindow(
  popoutKey: string,
  group: ThreadGroup,
  preferredTarget?: GroupPopoutTarget | null,
): boolean {
  const dest = findGroupPopoutByKey(popoutKey);
  if (!dest) return false;
  const source = findGroupPopout(group.id);
  let sourceNextTarget: GroupPopoutTarget | null | undefined;
  if (
    source &&
    source.key !== popoutKey &&
    source.groups.length > 1 &&
    targetBelongsToGroup(source.activeTarget, group.id)
  ) {
    const remainingGroupIds = source.groups
      .filter((entry) => entry.id !== group.id)
      .map((entry) => entry.id);
    sourceNextTarget = pickReplacementTargetForGroups(remainingGroupIds);
  }
  const target =
    preferredTarget ??
    (dest.activeTarget === null ? pickReplacementTargetForGroups([group.id]) : undefined) ??
    undefined;
  return addGroupToPopout(popoutKey, group, { target, sourceNextTarget });
}

/**
 * Returns `groupId` from its group pop-out window to the main window. If the window owns other
 * groups, keeps the window open and synchronously moves it off `groupId`'s thread if needed;
 * otherwise closes the window.
 */
export function returnGroupFromPopout(groupId: string): void {
  const popout = findGroupPopout(groupId);
  if (!popout) return;
  if (popout.groups.length <= 1) {
    closeGroupPopoutWindow(popout.key);
    return;
  }
  const remainingGroupIds = popout.groups
    .filter((entry) => entry.id !== groupId)
    .map((entry) => entry.id);
  const nextTarget = targetBelongsToGroup(popout.activeTarget, groupId)
    ? pickReplacementTargetForGroups(remainingGroupIds)
    : undefined;
  removeGroupFromPopout(popout.key, groupId, nextTarget);
}

/**
 * Releases `threadRef` from any pop-out currently owning it so the main window can mount it
 * immediately: closes its standalone pop-out, and moves any group pop-out displaying it onto
 * another visible member or unsent draft across its owned groups (or closes it if none exists).
 */
export function releaseThreadForMainWindow(threadRef: ScopedThreadRef): void {
  closeThreadPopout(threadRef);
  const key = scopedThreadKey(threadRef);
  const groupPopouts = useThreadPopoutStore
    .getState()
    .popouts.filter((popout) => popout.kind === "group" && activePopoutThreadKey(popout) === key);
  if (groupPopouts.length === 0) return;
  const preferredGroupId = readThreadShell(threadRef)?.group?.id;
  for (const popout of groupPopouts) {
    if (popout.kind !== "group") continue;
    const next = pickReplacementTargetForGroups(
      popout.groups.map((entry) => entry.id),
      { excludeThreadKey: key, ...(preferredGroupId ? { preferredGroupId } : {}) },
    );
    if (next) {
      setGroupPopoutTarget(popout.key, next);
    } else {
      closeGroupPopoutWindow(popout.key);
    }
  }
}

/**
 * Releases `threadRef` from its standalone pop-out: if its group is currently popped out into a
 * group window, reveals that group window on `threadRef`; otherwise releases any pop-out ownership,
 * raises the main window, and navigates it to `threadRef`.
 */
export function returnThreadToMainWindow(router: AnyRouter, threadRef: ScopedThreadRef): void {
  const groupId = readThreadShell(threadRef)?.group?.id ?? null;
  if (groupId !== null && findGroupPopout(groupId) !== undefined) {
    closeThreadPopout(threadRef);
    revealGroupPopout(groupId, { kind: "server", threadRef });
    return;
  }
  releaseThreadForMainWindow(threadRef);
  void window.desktopBridge?.revealWindow();
  void unwrapMainRouter(router).navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(threadRef),
  });
}

/**
 * For a pop-out window (single thread or group): closes the window, guarantees main-window
 * ownership of its active thread or draft, and brings the main window to it. Null in the main window.
 */
export function useReturnToMainWindow(): (() => void) | null {
  const view = useOwnerWindow();
  const router = useRouter();
  const popout = useThreadPopoutStore((state) =>
    state.popouts.find((entry) => entry.window === view),
  );
  if (popout === undefined) return null;
  if (popout.kind === "thread") {
    const { threadRef } = popout;
    return () => returnThreadToMainWindow(router, threadRef);
  }
  const { key: popoutKey, activeTarget } = popout;
  return () => {
    closeGroupPopoutWindow(popoutKey);
    const mainRouter = unwrapMainRouter(router);
    void window.desktopBridge?.revealWindow();
    if (activeTarget?.kind === "server") {
      closeThreadPopout(activeTarget.threadRef);
      void mainRouter.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(activeTarget.threadRef),
      });
    } else if (activeTarget?.kind === "draft") {
      closeThreadPopout(activeTarget.threadRef);
      void mainRouter.navigate({
        to: "/draft/$draftId",
        params: { draftId: activeTarget.draftId },
      });
    }
  };
}
