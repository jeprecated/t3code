import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { useRouter, type AnyRouter } from "@tanstack/react-router";
import { type M, msg } from "gt-react";

import { toastManager } from "./components/ui/toast";
import { DraftId, useComposerDraftStore } from "./composerDraftStore";
import { useOwnerWindow } from "./lib/ownerWindow";
import { appAtomRegistry } from "./rpc/atomRegistry";
import {
  readDelegatedUnderParent,
  readEnvironmentThreadGroupsEnabled,
  readProject,
  readThreadOwnerGroup,
  readThreadShells,
} from "./state/entities";
import { readEnvironmentScope } from "./state/session";
import { environmentThreadShells } from "./state/threads";
import {
  activePopoutThreadKey,
  addGroupToPopout,
  closeGroupPopoutWindow,
  closeThreadPopout,
  findAnyGroupPopout,
  findAnyGroupPopoutByKey,
  findSingleThreadPopout,
  findSnoozedGroupPopout,
  findSnoozedGroupPopoutByKey,
  findSnoozedSingleThreadPopout,
  openGroupPopout,
  openThreadPopout,
  removeGroupFromPopout,
  restoreGroupsPopout,
  revealGroupPopout,
  revealGroupPopoutByKey,
  revealThreadPopout,
  setGroupPopoutTarget,
  unwrapMainRouter,
  useThreadPopoutStore,
  type GroupPopoutTarget,
  type SnoozedGroupThreadPopout,
} from "./threadPopoutStore";
import { buildThreadRouteParams } from "./threadRoutes";

/** Human-readable label for a group pop-out window across window titles and menus. */
export function formatGroupPopoutLabel(groups: ReadonlyArray<Pick<ThreadGroup, "name">>): string {
  if (groups.length === 0) return "";
  if (groups.length === 1) return groups[0]!.name;
  if (groups.length === 2) return `${groups[0]!.name}, ${groups[1]!.name}`;
  return `${groups[0]!.name}, ${groups[1]!.name} +${groups.length - 2}`;
}

/** Whether `environmentId` can currently accept a new grouped thread. */
export function canCreateGroupedThreadInEnvironment(
  environmentId: EnvironmentId,
  connectedEnvironmentIds: ReadonlyArray<EnvironmentId>,
): boolean {
  return (
    connectedEnvironmentIds.includes(environmentId) &&
    readEnvironmentThreadGroupsEnabled(environmentId) &&
    readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
  );
}

/**
 * Shared destination resolver for creating a new thread inside `group` across shortcuts and the
 * Command Palette. Checks connectivity, non-archived project, group support, and operate scope,
 * including both active/inactive drafts and server threads in `group`.
 */
export function resolveGroupNewThreadProjectRef(input: {
  readonly groupId: string;
  readonly activeThread?:
    | {
        readonly environmentId: EnvironmentId;
        readonly projectId: ProjectId;
        readonly group?: { readonly id: string } | null | undefined;
      }
    | null
    | undefined;
  readonly activeDraft?:
    | {
        readonly environmentId: EnvironmentId;
        readonly projectId: ProjectId;
        readonly group?: { readonly id: string } | null | undefined;
      }
    | null
    | undefined;
  readonly members: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly group?: { readonly id: string } | null | undefined;
  }>;
  readonly connectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
}): ScopedProjectRef | null {
  const { groupId, activeThread, activeDraft, members, connectedEnvironmentIds } = input;
  const draftSessions = Object.values(useComposerDraftStore.getState().draftThreadsByThreadKey)
    .filter((session) => session.promotedTo == null && session.group?.id === groupId)
    .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt));
  const candidates: Array<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }> = [
    ...(activeThread?.group?.id === groupId ? [activeThread] : []),
    ...(activeDraft?.group?.id === groupId ? [activeDraft] : []),
    ...members.filter((member) => member.group?.id === groupId),
    ...draftSessions,
  ];
  for (const candidate of candidates) {
    if (!canCreateGroupedThreadInEnvironment(candidate.environmentId, connectedEnvironmentIds)) {
      continue;
    }
    const projectRef = scopeProjectRef(candidate.environmentId, candidate.projectId);
    const project = readProject(projectRef);
    if (project && project.archivedAt == null) return projectRef;
  }
  return null;
}

/**
 * Picks a connected, group-capable scratch environment for a new no-project thread in `group`.
 */
export function resolveGroupScratchEnvironmentId(input: {
  readonly groupId: string;
  readonly activeEnvironmentId: EnvironmentId | null;
  readonly members: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly group?: { readonly id: string } | null | undefined;
  }>;
  readonly connectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly scratchWorkspaceRootFor: (environmentId: EnvironmentId | null) => string | null;
  readonly preferredEnvironmentId: EnvironmentId | null;
}): EnvironmentId | null {
  const {
    groupId,
    activeEnvironmentId,
    members,
    connectedEnvironmentIds,
    scratchWorkspaceRootFor,
    preferredEnvironmentId,
  } = input;
  const draftEnvironments = Object.values(useComposerDraftStore.getState().draftThreadsByThreadKey)
    .filter((session) => session.promotedTo == null && session.group?.id === groupId)
    .map((session) => session.environmentId);
  const candidates: Array<EnvironmentId | null> = [
    activeEnvironmentId,
    ...members
      .filter((member) => member.group?.id === groupId)
      .map((member) => member.environmentId),
    ...draftEnvironments,
    preferredEnvironmentId,
    ...connectedEnvironmentIds,
  ];
  const seen = new Set<EnvironmentId>();
  for (const environmentId of candidates) {
    if (environmentId === null || seen.has(environmentId)) continue;
    seen.add(environmentId);
    if (
      canCreateGroupedThreadInEnvironment(environmentId, connectedEnvironmentIds) &&
      scratchWorkspaceRootFor(environmentId) !== null
    ) {
      return environmentId;
    }
  }
  return null;
}

function reportThreadPopoutFailure(m: M | undefined, error?: unknown): void {
  if (!m) return;
  toastManager.add({
    type: "error",
    title: m(msg("Could not open the thread window")),
    ...(error instanceof Error ? { description: error.message } : {}),
  });
}

function reportGroupPopoutFailure(m: M | undefined, error?: unknown): void {
  if (!m) return;
  toastManager.add({
    type: "error",
    title: m(msg("Could not open the group window")),
    ...(error instanceof Error ? { description: error.message } : {}),
  });
}

/** Opens the thread in its own window. A failure leaves the thread where it is and says so. */
export function popOutThread(threadRef: ScopedThreadRef, m: M): void {
  const reportFailure = (error?: unknown) => reportThreadPopoutFailure(m, error);
  void openThreadPopout(threadRef, () => import("./components/threadPopoutChat")).then((opened) => {
    if (!opened) reportFailure();
  }, reportFailure);
}

/** Opens a thread group in its own window with a group-locked sidebar, or wakes its snoozed window. */
export function popOutThreadGroup(
  group: ThreadGroup,
  initialTarget: GroupPopoutTarget | null,
  m: M,
): void {
  const snoozed = findSnoozedGroupPopout(group.id);
  if (snoozed) {
    wakeSnoozedGroupPopout(snoozed.key, {
      ...(initialTarget !== null ? { target: initialTarget } : {}),
      m,
    });
    return;
  }
  const reportFailure = (error?: unknown) => reportGroupPopoutFailure(m, error);
  void openGroupPopout(group, initialTarget, () => import("./components/threadPopoutGroup")).then(
    (opened) => {
      if (!opened) reportFailure();
    },
    reportFailure,
  );
}

function resolveSnoozedGroupInitialTarget(
  snoozed: SnoozedGroupThreadPopout,
  targetOverride?: GroupPopoutTarget | null,
): GroupPopoutTarget | null {
  if (targetOverride !== undefined) return targetOverride;
  const groupIds = snoozed.groups.map((group) => group.id);
  const groupIdSet = new Set(groupIds);
  if (snoozed.activeDraftId) {
    const draftStore = useComposerDraftStore.getState();
    const session = draftStore.getDraftSession(snoozed.activeDraftId);
    if (session && session.group && groupIdSet.has(session.group.id)) {
      return {
        kind: "draft",
        draftId: snoozed.activeDraftId,
        threadRef: session.promotedTo ?? scopeThreadRef(session.environmentId, session.threadId),
      };
    }
    const redirect = draftStore.getPromotedDraftRedirect(snoozed.activeDraftId);
    if (redirect && groupIdSet.has(readThreadOwnerGroup(redirect)?.id ?? "")) {
      return { kind: "server", threadRef: redirect };
    }
  }
  if (snoozed.activeTarget !== null) return snoozed.activeTarget;
  return pickReplacementTargetForGroups(groupIds);
}

/** Reopens a snoozed standalone thread pop-out window. Returns false if not snoozed. */
export function wakeSnoozedThreadPopout(threadRef: ScopedThreadRef, m?: M): boolean {
  if (!findSnoozedSingleThreadPopout(threadRef)) return false;
  const reportFailure = (error?: unknown) => reportThreadPopoutFailure(m, error);
  void openThreadPopout(threadRef, () => import("./components/threadPopoutChat")).then((opened) => {
    if (!opened) reportFailure();
  }, reportFailure);
  return true;
}

/** Reopens a snoozed group pop-out window by key, restoring all of its groups and sidebar mode. */
export function wakeSnoozedGroupPopout(
  popoutKey: string,
  options?: { readonly target?: GroupPopoutTarget | null | undefined; readonly m?: M | undefined },
): boolean {
  const snoozed = findSnoozedGroupPopoutByKey(popoutKey);
  if (!snoozed) return false;
  const initialTarget = resolveSnoozedGroupInitialTarget(snoozed, options?.target);
  const reportFailure = (error?: unknown) => reportGroupPopoutFailure(options?.m, error);
  void restoreGroupsPopout(
    snoozed.groups,
    initialTarget,
    () => import("./components/threadPopoutGroup"),
    { groupByGroups: snoozed.groupByGroups },
  ).then((outcome) => {
    if (outcome === "failed") reportFailure();
  }, reportFailure);
  return true;
}

/** Raises an open thread pop-out, or reopens it if snoozed. */
export function revealOrWakeThreadPopout(threadRef: ScopedThreadRef, m?: M): boolean {
  if (revealThreadPopout(threadRef)) return true;
  if (wakeSnoozedThreadPopout(threadRef, m)) return true;
  const key = scopedThreadKey(threadRef);
  const snoozedGroup = useThreadPopoutStore
    .getState()
    .snoozedPopouts.find(
      (entry): entry is SnoozedGroupThreadPopout =>
        entry.kind === "group" &&
        entry.activeTarget !== null &&
        scopedThreadKey(entry.activeTarget.threadRef) === key,
    );
  if (snoozedGroup) {
    return wakeSnoozedGroupPopout(snoozedGroup.key, {
      target: { kind: "server", threadRef },
      m,
    });
  }
  return false;
}

/** Raises the open group pop-out owning `groupId`, or reopens it if snoozed. */
export function revealOrWakeGroupPopout(
  groupId: string,
  target?: GroupPopoutTarget,
  m?: M,
): boolean {
  if (revealGroupPopout(groupId, target)) return true;
  const snoozed = findSnoozedGroupPopout(groupId);
  if (!snoozed) return false;
  return wakeSnoozedGroupPopout(snoozed.key, { target, m });
}

/** Raises an open group pop-out by key, or reopens it if snoozed. */
export function revealOrWakeGroupPopoutByKey(
  popoutKey: string,
  target?: GroupPopoutTarget,
  m?: M,
): boolean {
  if (revealGroupPopoutByKey(popoutKey, target)) return true;
  return wakeSnoozedGroupPopout(popoutKey, { target, m });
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
    if (redirect) return readThreadOwnerGroup(redirect)?.id === groupId;
  }
  return readThreadOwnerGroup(target.threadRef)?.id === groupId;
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
 * Adds `group` to an existing open or snoozed group pop-out window (moving it atomically from any
 * other group pop-out that owns it without double-mounting its active thread).
 */
export function addGroupToPopoutWindow(
  popoutKey: string,
  group: ThreadGroup,
  preferredTarget?: GroupPopoutTarget | null,
): boolean {
  const dest = findAnyGroupPopoutByKey(popoutKey);
  if (!dest) return false;
  const source = findAnyGroupPopout(group.id);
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
 * Returns `groupId` from its open or snoozed group pop-out window to the main window. If the window
 * owns other groups, keeps it with its remaining groups and moves off `groupId`'s thread if needed;
 * otherwise closes/removes the window.
 */
export function returnGroupFromPopout(groupId: string): void {
  const popout = findAnyGroupPopout(groupId);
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

/** Raises or wakes the window that owns `threadRef`: its own, or its group's, switched to it. */
export function revealOrWakeOwningPopout(threadRef: ScopedThreadRef, m?: M): boolean {
  if (revealOrWakeThreadPopout(threadRef, m)) return true;
  const groupId = readThreadOwnerGroup(threadRef)?.id;
  return (
    groupId !== undefined && revealOrWakeGroupPopout(groupId, { kind: "server", threadRef }, m)
  );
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
  const preferredGroupId = readThreadOwnerGroup(threadRef)?.id;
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
  const groupId = readThreadOwnerGroup(threadRef)?.id ?? null;
  if (groupId !== null && findAnyGroupPopout(groupId) !== undefined) {
    closeThreadPopout(threadRef);
    revealOrWakeGroupPopout(groupId, { kind: "server", threadRef });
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
