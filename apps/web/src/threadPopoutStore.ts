import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import * as Schema from "effect/Schema";
import { create } from "zustand";

import type { DraftId } from "./composerDraftStore";
import { isElectron } from "./env";
import { rightPanelHostRef } from "./rightPanelHosts";
import {
  getLocalStorageItem,
  removeLocalStorageItem,
  setLocalStorageItem,
} from "./hooks/useLocalStorage";
import type { AppRouter } from "./router";
import { readAppliedThemeCss, subscribeThemeCss } from "./themeCss";
import { trackPenPresses } from "./lib/pressPointer";

const POPOUT_WINDOWS_STORAGE_KEY = "t3code:popout-windows:v1";

const PersistedThreadPopoutSchema = Schema.Struct({
  kind: Schema.Literal("thread"),
  environmentId: EnvironmentId,
  threadId: ThreadId,
  snoozed: Schema.optionalKey(Schema.Boolean),
  snoozedUntil: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const PersistedGroupPopoutSchema = Schema.Struct({
  kind: Schema.Literal("group"),
  groups: Schema.Array(ThreadGroup),
  groupByGroups: Schema.Boolean,
  activeThread: Schema.NullOr(
    Schema.Struct({
      environmentId: EnvironmentId,
      threadId: ThreadId,
    }),
  ),
  activeDraftId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  snoozed: Schema.optionalKey(Schema.Boolean),
  snoozedUntil: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const PersistedPopoutWindowSchema = Schema.Union([
  PersistedThreadPopoutSchema,
  PersistedGroupPopoutSchema,
]);

const PersistedPopoutWindowsSchema = Schema.Array(PersistedPopoutWindowSchema);

export type PersistedPopoutWindow = typeof PersistedPopoutWindowSchema.Type;

export type GroupPopoutTarget =
  | { readonly kind: "server"; readonly threadRef: ScopedThreadRef }
  | { readonly kind: "draft"; readonly draftId: DraftId; readonly threadRef: ScopedThreadRef };

interface PopoutWindowBase {
  readonly key: string;
  /** The window's name, which is how the desktop app finds it. */
  readonly name: string;
  readonly window: Window;
  /** Where React draws the pop-out content. */
  readonly chat: HTMLElement;
  /** Where the pop-out's menus, popovers, tooltips and dialogs mount. */
  readonly popups: HTMLElement;
  /** The chat, which the opener loads before it lists the window. */
  readonly ChatView: typeof import("./components/ChatView").default;
  readonly stopMirroringStyles: () => void;
}

export interface SingleThreadPopout extends PopoutWindowBase {
  readonly kind: "thread";
  readonly threadRef: ScopedThreadRef;
}

export interface GroupThreadPopout extends PopoutWindowBase {
  readonly kind: "group";
  /** Groups currently owned by this pop-out window, in display order. Non-empty while open. */
  readonly groups: ReadonlyArray<ThreadGroup>;
  /** Thread or draft currently viewed inside this group pop-out window. */
  readonly activeTarget: GroupPopoutTarget | null;
  /** Per-window back/forward navigation stack for `navigation.back` / `navigation.forward`. */
  readonly history: ReadonlyArray<GroupPopoutTarget>;
  readonly historyIndex: number;
  /** Most-recently-viewed targets in this window (newest first), for `thread.recent.next` / `previous`. */
  readonly recentTargets: ReadonlyArray<GroupPopoutTarget>;
  /** Whether the sidebar groups threads by thread group (true) or shows a flat top-down list (false). */
  readonly groupByGroups: boolean;
  /** macOS fullscreen state tracked synchronously from window creation. */
  readonly isFullscreen: boolean;
  /** The group-locked sidebar, loaded with the first group pop-out window. */
  readonly GroupPopoutSidebar: typeof import("./components/GroupPopoutSidebar").GroupPopoutSidebar;
}

export type ThreadPopout = SingleThreadPopout | GroupThreadPopout;

/** A single-thread pop-out whose native window is closed while keeping the thread popped out. */
export interface SnoozedSingleThreadPopout {
  readonly kind: "thread";
  readonly key: string;
  readonly threadRef: ScopedThreadRef;
  /** Optional ISO timestamp when the window should automatically reopen; null/undefined means manual wake. */
  readonly snoozedUntil?: string | null | undefined;
}

/** A group pop-out whose native window is closed while keeping its groups popped out. */
export interface SnoozedGroupThreadPopout {
  readonly kind: "group";
  readonly key: string;
  readonly groups: ReadonlyArray<ThreadGroup>;
  readonly activeTarget: GroupPopoutTarget | null;
  /** Preserved across restarts when the active target was an unsent draft. */
  readonly activeDraftId?: DraftId | null | undefined;
  readonly groupByGroups: boolean;
  /** Optional ISO timestamp when the window should automatically reopen; null/undefined means manual wake. */
  readonly snoozedUntil?: string | null | undefined;
}

export type SnoozedPopout = SnoozedSingleThreadPopout | SnoozedGroupThreadPopout;
export type AnySingleThreadPopout = SingleThreadPopout | SnoozedSingleThreadPopout;
export type AnyGroupThreadPopout = GroupThreadPopout | SnoozedGroupThreadPopout;
export type AnyThreadPopout = ThreadPopout | SnoozedPopout;

export function isSnoozedPopout(popout: AnyThreadPopout): popout is SnoozedPopout {
  return !("window" in popout);
}

/**
 * Threads and thread groups shown in their own window, drawn into an empty document via a React
 * portal. Desktop only: Chromium freezes covered browser pages, which would freeze their pop-outs.
 */
export const useThreadPopoutStore = create<{
  readonly popouts: ReadonlyArray<ThreadPopout>;
  /** Pop-out windows whose native windows are closed while keeping their threads/groups popped out. */
  readonly snoozedPopouts: ReadonlyArray<SnoozedPopout>;
  /** Saved pop-out windows waiting for their threads or groups to arrive after a restart. */
  readonly pendingRestore: ReadonlyArray<PersistedPopoutWindow>;
  /**
   * The quote each pop-out last went to, by thread key. The main window keeps a quote in its URL;
   * a pop-out must leave that URL alone.
   */
  readonly citations: Readonly<Record<string, ThreadPopoutCitation>>;
  /** The pop-out the user last worked in, by popout key; null when that is the main window. */
  readonly workingKey: string | null;
}>(() => ({
  popouts: [],
  snoozedPopouts: [],
  pendingRestore: [],
  citations: {},
  workingKey: null,
}));

export interface ThreadPopoutCitation {
  readonly citation: AssistantCitation;
  /** Changes on every click, so the same quote can be revealed again. */
  readonly activation: string;
}

export const threadPopoutsSupported = isElectron;

// `window.open` reuses a window that has the same name, and a closing window keeps its name for a
// moment. A fresh name for each pop-out always makes a new window.
let openedPopouts = 0;
let openedGroupPopouts = 0;

// Pop-out routers wrap the main router; these maps let callers read a pop-out router's own target
// or reach the underlying main router directly for explicit "Return to main window" actions.
const popoutRouterMeta = new WeakMap<
  object,
  {
    readonly baseRouter: AppRouter;
    readonly readTarget: () => GroupPopoutTarget | null;
  }
>();

export function registerPopoutRouter(
  popoutRouter: object,
  baseRouter: AppRouter,
  readTarget: () => GroupPopoutTarget | null,
): void {
  popoutRouterMeta.set(popoutRouter, { baseRouter, readTarget });
}

export function isPopoutRouter(router: object): boolean {
  return popoutRouterMeta.has(router);
}

export function readPopoutRouterTarget(router: object): GroupPopoutTarget | null | undefined {
  return popoutRouterMeta.get(router)?.readTarget();
}

export function unwrapMainRouter<TRouter extends object>(router: TRouter): TRouter {
  return (popoutRouterMeta.get(router)?.baseRouter as TRouter | undefined) ?? router;
}

function nextGroupPopoutKey(): string {
  openedGroupPopouts += 1;
  return `thread-groups:${openedGroupPopouts}`;
}

export function activePopoutThreadRef(popout: AnyThreadPopout): ScopedThreadRef | null {
  if (popout.kind === "thread") return popout.threadRef;
  return popout.activeTarget?.threadRef ?? null;
}

export function activePopoutThreadKey(popout: AnyThreadPopout): string | null {
  const ref = activePopoutThreadRef(popout);
  return ref === null ? null : scopedThreadKey(ref);
}

function groupPopoutTargetsEqual(
  left: GroupPopoutTarget | null,
  right: GroupPopoutTarget | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null || left.kind !== right.kind) return false;
  if (left.kind === "draft" && right.kind === "draft") {
    return (
      left.draftId === right.draftId &&
      left.threadRef.environmentId === right.threadRef.environmentId &&
      left.threadRef.threadId === right.threadRef.threadId
    );
  }
  return (
    left.kind === "server" &&
    right.kind === "server" &&
    left.threadRef.environmentId === right.threadRef.environmentId &&
    left.threadRef.threadId === right.threadRef.threadId
  );
}

function ownedPopoutThreadKeys(popouts: ReadonlyArray<ThreadPopout>): Set<string> {
  const keys = new Set<string>();
  for (const popout of popouts) {
    const key = activePopoutThreadKey(popout);
    if (key !== null) keys.add(key);
  }
  return keys;
}

function pruneReleasedCitations(
  previousPopouts: ReadonlyArray<ThreadPopout>,
  nextPopouts: ReadonlyArray<ThreadPopout>,
  citations: Readonly<Record<string, ThreadPopoutCitation>>,
): Readonly<Record<string, ThreadPopoutCitation>> {
  const nextKeys = ownedPopoutThreadKeys(nextPopouts);
  const prevKeys = ownedPopoutThreadKeys(previousPopouts);
  let removed = false;
  for (const key of prevKeys) {
    if (!nextKeys.has(key) && key in citations) {
      removed = true;
      break;
    }
  }
  if (!removed) return citations;
  return Object.fromEntries(
    Object.entries(citations).filter(([key]) => !prevKeys.has(key) || nextKeys.has(key)),
  );
}

export function findSingleThreadPopout(threadRef: ScopedThreadRef): SingleThreadPopout | undefined {
  const key = scopedThreadKey(threadRef);
  return useThreadPopoutStore
    .getState()
    .popouts.find(
      (popout): popout is SingleThreadPopout => popout.kind === "thread" && popout.key === key,
    );
}

export function findSnoozedSingleThreadPopout(
  threadRef: ScopedThreadRef,
): SnoozedSingleThreadPopout | undefined {
  const key = scopedThreadKey(threadRef);
  return useThreadPopoutStore
    .getState()
    .snoozedPopouts.find(
      (popout): popout is SnoozedSingleThreadPopout =>
        popout.kind === "thread" && popout.key === key,
    );
}

function selectThreadPopout<TPopout extends AnyThreadPopout>(
  popouts: ReadonlyArray<TPopout>,
  key: string | null,
): TPopout | undefined {
  if (key === null) return undefined;
  // A standalone thread pop-out takes precedence when a group pop-out also points at that thread.
  const single = popouts.find((popout) => popout.kind === "thread" && popout.key === key);
  if (single) return single;
  return popouts.find(
    (popout) =>
      popout.kind === "group" &&
      popout.activeTarget !== null &&
      scopedThreadKey(popout.activeTarget.threadRef) === key,
  );
}

function findThreadPopout(threadRef: ScopedThreadRef): ThreadPopout | undefined {
  return selectThreadPopout(useThreadPopoutStore.getState().popouts, scopedThreadKey(threadRef));
}

function selectAnyThreadPopout(
  state: {
    readonly popouts: ReadonlyArray<ThreadPopout>;
    readonly snoozedPopouts: ReadonlyArray<SnoozedPopout>;
  },
  key: string | null,
): AnyThreadPopout | undefined {
  if (key === null) return undefined;
  // Prefer a standalone pop-out (live or snoozed) over a group pop-out pointing at that thread.
  const single =
    state.popouts.find((popout) => popout.kind === "thread" && popout.key === key) ??
    state.snoozedPopouts.find((popout) => popout.kind === "thread" && popout.key === key);
  if (single) return single;
  return selectThreadPopout(state.popouts, key) ?? selectThreadPopout(state.snoozedPopouts, key);
}

export function findGroupPopout(groupId: string): GroupThreadPopout | undefined {
  return useThreadPopoutStore
    .getState()
    .popouts.find(
      (popout): popout is GroupThreadPopout =>
        popout.kind === "group" && popout.groups.some((group) => group.id === groupId),
    );
}

export function findSnoozedGroupPopout(groupId: string): SnoozedGroupThreadPopout | undefined {
  return useThreadPopoutStore
    .getState()
    .snoozedPopouts.find(
      (popout): popout is SnoozedGroupThreadPopout =>
        popout.kind === "group" && popout.groups.some((group) => group.id === groupId),
    );
}

export function findAnyGroupPopout(groupId: string): AnyGroupThreadPopout | undefined {
  return findGroupPopout(groupId) ?? findSnoozedGroupPopout(groupId);
}

export function findGroupPopoutByKey(popoutKey: string): GroupThreadPopout | undefined {
  return useThreadPopoutStore
    .getState()
    .popouts.find(
      (popout): popout is GroupThreadPopout => popout.kind === "group" && popout.key === popoutKey,
    );
}

export function findSnoozedGroupPopoutByKey(
  popoutKey: string,
): SnoozedGroupThreadPopout | undefined {
  return useThreadPopoutStore
    .getState()
    .snoozedPopouts.find(
      (popout): popout is SnoozedGroupThreadPopout =>
        popout.kind === "group" && popout.key === popoutKey,
    );
}

export function findAnyGroupPopoutByKey(popoutKey: string): AnyGroupThreadPopout | undefined {
  return findGroupPopoutByKey(popoutKey) ?? findSnoozedGroupPopoutByKey(popoutKey);
}

export function useThreadPopout(threadRef: ScopedThreadRef | null): AnyThreadPopout | undefined {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  return useThreadPopoutStore((state) => selectAnyThreadPopout(state, key));
}

export function useSingleThreadPopout(
  threadRef: ScopedThreadRef | null,
): AnySingleThreadPopout | undefined {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  return useThreadPopoutStore((state) =>
    key === null
      ? undefined
      : (state.popouts.find(
          (popout): popout is SingleThreadPopout => popout.kind === "thread" && popout.key === key,
        ) ??
        state.snoozedPopouts.find(
          (popout): popout is SnoozedSingleThreadPopout =>
            popout.kind === "thread" && popout.key === key,
        )),
  );
}

export function useGroupPopout(groupId: string | null): AnyGroupThreadPopout | undefined {
  return useThreadPopoutStore((state) =>
    groupId === null
      ? undefined
      : (state.popouts.find(
          (popout): popout is GroupThreadPopout =>
            popout.kind === "group" && popout.groups.some((group) => group.id === groupId),
        ) ??
        state.snoozedPopouts.find(
          (popout): popout is SnoozedGroupThreadPopout =>
            popout.kind === "group" && popout.groups.some((group) => group.id === groupId),
        )),
  );
}

export function useDraftPopout(draftId: DraftId | null): AnyGroupThreadPopout | undefined {
  return useThreadPopoutStore((state) =>
    draftId === null
      ? undefined
      : (state.popouts.find(
          (popout): popout is GroupThreadPopout =>
            popout.kind === "group" &&
            popout.activeTarget?.kind === "draft" &&
            popout.activeTarget.draftId === draftId,
        ) ??
        state.snoozedPopouts.find(
          (popout): popout is SnoozedGroupThreadPopout =>
            popout.kind === "group" &&
            ((popout.activeTarget?.kind === "draft" && popout.activeTarget.draftId === draftId) ||
              popout.activeDraftId === draftId),
        )),
  );
}

/**
 * The pop-out the user is working in, if it is not the main window. The app's dialogs and toasts
 * are hosted once, in the main window's tree; they draw in this window so the user sees them.
 */
export function useWorkingThreadPopout(): ThreadPopout | undefined {
  return useThreadPopoutStore((state) =>
    state.popouts.find((popout) => popout.key === state.workingKey),
  );
}

/** Finds the open pop-out whose native `Window` is `view`. */
export function findPopoutByWindow(view: Window): ThreadPopout | undefined {
  return useThreadPopoutStore.getState().popouts.find((popout) => popout.window === view);
}

/** The native `Window` of the pop-out the user is working in, or null when that is the main window. */
export function workingThreadPopoutWindow(): Window | null {
  const { popouts, workingKey } = useThreadPopoutStore.getState();
  if (workingKey === null) return null;
  return popouts.find((popout) => popout.key === workingKey)?.window ?? null;
}

/** Stable key for the active target of `view` when `view` is a pop-out, else null. */
export function activePopoutTargetKeyForWindow(view: Window): string | null {
  const popout = findPopoutByWindow(view);
  if (!popout) return null;
  if (popout.kind === "thread") return `thread:${scopedThreadKey(popout.threadRef)}`;
  if (popout.activeTarget === null) return null;
  return popout.activeTarget.kind === "draft"
    ? `draft:${popout.activeTarget.draftId}`
    : `server:${scopedThreadKey(popout.activeTarget.threadRef)}`;
}

let watchingMainWindowFocus = false;
function watchMainWindowFocus(): void {
  if (watchingMainWindowFocus) return;
  watchingMainWindowFocus = true;
  window.addEventListener("focus", () => useThreadPopoutStore.setState({ workingKey: null }));
}

let watchingMainWindowUnload = false;
let unloadingMainWindow = false;
function watchMainWindowUnload(): void {
  if (watchingMainWindowUnload || typeof window === "undefined") return;
  watchingMainWindowUnload = true;
  const markUnloading = () => {
    unloadingMainWindow = true;
  };
  window.addEventListener("beforeunload", markUnloading);
  window.addEventListener("pagehide", markUnloading);
}

function serializePopout(popout: AnyThreadPopout): PersistedPopoutWindow {
  const snoozed = isSnoozedPopout(popout);
  const snoozedUntil = snoozed ? (popout.snoozedUntil ?? null) : null;
  if (popout.kind === "thread") {
    return {
      kind: "thread",
      environmentId: popout.threadRef.environmentId,
      threadId: popout.threadRef.threadId,
      ...(snoozed ? { snoozed: true } : {}),
      ...(snoozedUntil !== null ? { snoozedUntil } : {}),
    };
  }
  const activeDraftId =
    popout.activeTarget?.kind === "draft"
      ? popout.activeTarget.draftId
      : snoozed
        ? (popout.activeDraftId ?? null)
        : null;
  return {
    kind: "group",
    groups: popout.groups,
    groupByGroups: popout.groupByGroups,
    activeThread:
      popout.activeTarget?.kind === "server"
        ? {
            environmentId: popout.activeTarget.threadRef.environmentId,
            threadId: popout.activeTarget.threadRef.threadId,
          }
        : null,
    ...(activeDraftId !== null ? { activeDraftId } : {}),
    ...(snoozed ? { snoozed: true } : {}),
    ...(snoozedUntil !== null ? { snoozedUntil } : {}),
  };
}

function toSnoozedPopout(popout: ThreadPopout, snoozedUntil?: string | null): SnoozedPopout {
  const wakeAt = snoozedUntil ?? null;
  if (popout.kind === "thread") {
    return {
      kind: "thread",
      key: popout.key,
      threadRef: popout.threadRef,
      ...(wakeAt !== null ? { snoozedUntil: wakeAt } : {}),
    };
  }
  return {
    kind: "group",
    key: popout.key,
    groups: popout.groups,
    activeTarget: popout.activeTarget,
    ...(popout.activeTarget?.kind === "draft"
      ? { activeDraftId: popout.activeTarget.draftId }
      : {}),
    groupByGroups: popout.groupByGroups,
    ...(wakeAt !== null ? { snoozedUntil: wakeAt } : {}),
  };
}

function isSnoozedPopoutDue(snoozedUntil: string | null | undefined, nowMs: number): boolean {
  if (snoozedUntil == null) return false;
  const wakeMs = Date.parse(snoozedUntil);
  return Number.isFinite(wakeMs) && wakeMs <= nowMs;
}

function hydrateSnoozedPopout(entry: PersistedPopoutWindow): SnoozedPopout {
  const wakeAt = entry.snoozedUntil ?? null;
  if (entry.kind === "thread") {
    const threadRef = scopeThreadRef(entry.environmentId, entry.threadId);
    return {
      kind: "thread",
      key: scopedThreadKey(threadRef),
      threadRef,
      ...(wakeAt !== null ? { snoozedUntil: wakeAt } : {}),
    };
  }
  return {
    kind: "group",
    key: nextGroupPopoutKey(),
    groups: entry.groups,
    activeTarget:
      entry.activeThread !== null
        ? {
            kind: "server",
            threadRef: scopeThreadRef(
              entry.activeThread.environmentId,
              entry.activeThread.threadId,
            ),
          }
        : null,
    ...(entry.activeDraftId ? { activeDraftId: entry.activeDraftId as DraftId } : {}),
    groupByGroups: entry.groupByGroups,
    ...(wakeAt !== null ? { snoozedUntil: wakeAt } : {}),
  };
}

function dedupeSnoozedPopouts(
  popouts: ReadonlyArray<ThreadPopout>,
  snoozed: ReadonlyArray<SnoozedPopout>,
): ReadonlyArray<SnoozedPopout> {
  if (snoozed.length === 0) return snoozed;
  const openSingleKeys = new Set<string>();
  const openGroupIds = new Set<string>();
  for (const popout of popouts) {
    if (popout.kind === "thread") {
      openSingleKeys.add(scopedThreadKey(popout.threadRef));
    } else {
      for (const group of popout.groups) openGroupIds.add(group.id);
    }
  }
  const result: SnoozedPopout[] = [];
  for (const entry of snoozed) {
    if (entry.kind === "thread") {
      if (!openSingleKeys.has(entry.key)) result.push(entry);
      continue;
    }
    const remainingGroups = entry.groups.filter((group) => !openGroupIds.has(group.id));
    if (remainingGroups.length === 0) continue;
    result.push(
      remainingGroups.length === entry.groups.length
        ? entry
        : { ...entry, groups: remainingGroups },
    );
  }
  return result;
}

function dedupePendingRestore(
  popouts: ReadonlyArray<ThreadPopout>,
  pending: ReadonlyArray<PersistedPopoutWindow>,
  snoozed: ReadonlyArray<SnoozedPopout> = [],
): ReadonlyArray<PersistedPopoutWindow> {
  if (pending.length === 0) return pending;
  const claimedSingleKeys = new Set<string>();
  const claimedGroupIds = new Set<string>();
  for (const popout of [...popouts, ...snoozed]) {
    if (popout.kind === "thread") {
      claimedSingleKeys.add(scopedThreadKey(popout.threadRef));
    } else {
      for (const group of popout.groups) claimedGroupIds.add(group.id);
    }
  }
  const result: PersistedPopoutWindow[] = [];
  for (const entry of pending) {
    if (entry.kind === "thread") {
      const key = scopedThreadKey({
        environmentId: entry.environmentId,
        threadId: entry.threadId,
      });
      if (!claimedSingleKeys.has(key)) result.push(entry);
      continue;
    }
    const remainingGroups = entry.groups.filter((group) => !claimedGroupIds.has(group.id));
    if (remainingGroups.length === 0) continue;
    result.push(
      remainingGroups.length === entry.groups.length
        ? entry
        : { ...entry, groups: remainingGroups },
    );
  }
  return result;
}

function canPersistPopoutWindows(): boolean {
  return (
    !unloadingMainWindow &&
    (threadPopoutsSupported ||
      typeof globalThis.window?.desktopBridge?.allowThreadPopout === "function")
  );
}

let lastPersistedSnapshot: string | null = null;

function syncPersistedPopouts(): void {
  if (!canPersistPopoutWindows()) return;
  const { popouts, snoozedPopouts, pendingRestore } = useThreadPopoutStore.getState();
  const activeSnoozed = dedupeSnoozedPopouts(popouts, snoozedPopouts);
  const entries = [
    ...popouts.map(serializePopout),
    ...activeSnoozed.map(serializePopout),
    ...dedupePendingRestore(popouts, pendingRestore, activeSnoozed),
  ];
  const serialized = JSON.stringify(entries);
  if (serialized === lastPersistedSnapshot) return;
  try {
    if (entries.length === 0) {
      removeLocalStorageItem(POPOUT_WINDOWS_STORAGE_KEY);
    } else {
      setLocalStorageItem(POPOUT_WINDOWS_STORAGE_KEY, entries, PersistedPopoutWindowsSchema);
    }
    lastPersistedSnapshot = serialized;
  } catch {
    // Ignore storage quota or restricted storage failures; live windows keep working.
  }
}

/** Reads saved pop-out windows from localStorage without throwing on corrupt or legacy entries. */
export function readPersistedPopouts(): ReadonlyArray<PersistedPopoutWindow> {
  try {
    const stored = getLocalStorageItem(POPOUT_WINDOWS_STORAGE_KEY, PersistedPopoutWindowsSchema);
    if (!stored) return [];
    const seenSingleKeys = new Set<string>();
    const seenGroupIds = new Set<string>();
    const normalized: PersistedPopoutWindow[] = [];
    for (const entry of stored) {
      if (entry.kind === "thread") {
        const key = scopedThreadKey({
          environmentId: entry.environmentId,
          threadId: entry.threadId,
        });
        if (seenSingleKeys.has(key)) continue;
        seenSingleKeys.add(key);
        normalized.push(entry);
        continue;
      }
      const uniqueGroups = entry.groups.filter((group) => {
        if (seenGroupIds.has(group.id)) return false;
        seenGroupIds.add(group.id);
        return true;
      });
      if (uniqueGroups.length === 0) continue;
      normalized.push({ ...entry, groups: uniqueGroups });
    }
    return normalized;
  } catch {
    return [];
  }
}

/** Loads saved pop-out windows into `pendingRestore` and `snoozedPopouts` on desktop startup. */
export function hydratePendingPopoutRestores(): ReadonlyArray<PersistedPopoutWindow> {
  watchMainWindowUnload();
  const persisted = readPersistedPopouts();
  const { popouts } = useThreadPopoutStore.getState();
  const nowMs = Date.now();
  const staySnoozed: PersistedPopoutWindow[] = [];
  const toRestore: PersistedPopoutWindow[] = [];
  for (const entry of persisted) {
    if (entry.snoozed === true && !isSnoozedPopoutDue(entry.snoozedUntil, nowMs)) {
      staySnoozed.push(entry);
    } else if (entry.snoozed === true) {
      // Timed snooze elapsed while the app was closed: reopen the window on startup.
      const { snoozed: _snoozed, snoozedUntil: _snoozedUntil, ...reopened } = entry;
      toRestore.push(reopened);
    } else {
      toRestore.push(entry);
    }
  }
  const hydratedSnoozed = dedupeSnoozedPopouts(popouts, staySnoozed.map(hydrateSnoozedPopout));
  const dedupedPending = dedupePendingRestore(popouts, toRestore, hydratedSnoozed);
  useThreadPopoutStore.setState({
    snoozedPopouts: hydratedSnoozed,
    pendingRestore: dedupedPending,
  });
  return dedupedPending;
}

/** Removes a restored or obsolete saved entry from `pendingRestore` and updates storage. */
export function settlePendingPopoutRestore(entry: PersistedPopoutWindow): void {
  useThreadPopoutStore.setState((state) => {
    if (!state.pendingRestore.includes(entry)) return state;
    return { pendingRestore: state.pendingRestore.filter((candidate) => candidate !== entry) };
  });
  syncPersistedPopouts();
}

/** Clears saved pop-out window state (used by tests). */
export function clearPersistedPopouts(): void {
  lastPersistedSnapshot = null;
  unloadingMainWindow = false;
  useThreadPopoutStore.setState({ pendingRestore: [], snoozedPopouts: [] });
  try {
    removeLocalStorageItem(POPOUT_WINDOWS_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function isThreadPoppedOut(threadRef: ScopedThreadRef): boolean {
  return (
    selectAnyThreadPopout(useThreadPopoutStore.getState(), scopedThreadKey(threadRef)) !== undefined
  );
}

export function isSingleThreadPoppedOut(threadRef: ScopedThreadRef): boolean {
  return (
    findSingleThreadPopout(threadRef) !== undefined ||
    findSnoozedSingleThreadPopout(threadRef) !== undefined
  );
}

export function isGroupPoppedOut(groupId: string): boolean {
  return findAnyGroupPopout(groupId) !== undefined;
}

/** The window that shows the thread, if it is currently hosted in a pop-out. */
export function threadPopoutWindow(threadRef: ScopedThreadRef): Window | undefined {
  return (findThreadPopout(threadRef) ?? findThreadPopout(rightPanelHostRef(threadRef)))?.window;
}

/** Whether the user is looking at the thread in a pop-out window. */
export function isThreadPopoutFocused(threadRef: ScopedThreadRef): boolean {
  return threadPopoutWindow(threadRef)?.document.hasFocus() ?? false;
}

/** Shows a quote of the thread in its own window. */
export function showThreadPopoutCitation(
  threadRef: ScopedThreadRef,
  citation: ThreadPopoutCitation,
): void {
  useThreadPopoutStore.setState((state) => ({
    citations: { ...state.citations, [scopedThreadKey(threadRef)]: citation },
  }));
}

/** Drops a quote once the panel tab that showed it closes, so opening the tab again starts fresh. */
export function forgetThreadPopoutCitation(threadRef: ScopedThreadRef): void {
  const key = scopedThreadKey(threadRef);
  useThreadPopoutStore.setState((state) => {
    if (!(key in state.citations)) return state;
    const { [key]: _forgotten, ...citations } = state.citations;
    return { citations };
  });
}

/** The pop-out that has the keyboard, if one does. */
export function focusedThreadPopout(): ThreadPopout | undefined {
  return useThreadPopoutStore
    .getState()
    .popouts.find((popout) => popout.window.document.hasFocus());
}

/**
 * The clipboard of the window the user is working in. A document can write to the clipboard only
 * while it has focus, and a click in a pop-out leaves this page's document without it.
 */
export function focusedClipboard(): Clipboard {
  return (focusedThreadPopout()?.window.navigator ?? navigator).clipboard;
}

/**
 * Raises the thread's pop-out window, and says whether it has one. A page cannot raise an
 * Electron window by itself.
 */
export function revealThreadPopout(threadRef: ScopedThreadRef): boolean {
  const popout = findThreadPopout(threadRef);
  if (popout) void window.desktopBridge?.revealThreadPopout(popout.name);
  return popout !== undefined;
}

const MAX_GROUP_POPOUT_HISTORY = 50;

function sameGroupPopoutTargetIdentity(left: GroupPopoutTarget, right: GroupPopoutTarget): boolean {
  if (left.kind === "draft" && right.kind === "draft") return left.draftId === right.draftId;
  if (left.kind === "server" && right.kind === "server") {
    return (
      left.threadRef.environmentId === right.threadRef.environmentId &&
      left.threadRef.threadId === right.threadRef.threadId
    );
  }
  return false;
}

function recordRecentGroupTarget(
  recentTargets: ReadonlyArray<GroupPopoutTarget>,
  target: GroupPopoutTarget,
): ReadonlyArray<GroupPopoutTarget> {
  const next = [
    target,
    ...recentTargets.filter((entry) => !sameGroupPopoutTargetIdentity(entry, target)),
  ];
  return next.slice(0, MAX_GROUP_POPOUT_HISTORY);
}

function withGroupPopoutTarget(
  popout: GroupThreadPopout,
  target: GroupPopoutTarget | null,
  options?: { readonly replace?: boolean | undefined },
): GroupThreadPopout {
  if (groupPopoutTargetsEqual(popout.activeTarget, target)) return popout;
  if (target === null) {
    return { ...popout, activeTarget: null };
  }
  if (options?.replace === true && popout.activeTarget !== null) {
    const previous = popout.activeTarget;
    const rewrite = (entry: GroupPopoutTarget) =>
      sameGroupPopoutTargetIdentity(entry, previous) ? target : entry;
    const nextHistory =
      popout.history.length > 0
        ? popout.history.map((entry, index) =>
            index === popout.historyIndex ? target : rewrite(entry),
          )
        : [target];
    const dedupedRecent: GroupPopoutTarget[] = [];
    for (const entry of popout.recentTargets.map(rewrite)) {
      if (!dedupedRecent.some((kept) => sameGroupPopoutTargetIdentity(kept, entry))) {
        dedupedRecent.push(entry);
      }
    }
    return {
      ...popout,
      activeTarget: target,
      history: nextHistory,
      historyIndex: popout.history.length > 0 ? popout.historyIndex : 0,
      recentTargets:
        dedupedRecent.length > 0 ? recordRecentGroupTarget(dedupedRecent, target) : [target],
    };
  }
  const truncated =
    popout.historyIndex >= 0 ? popout.history.slice(0, popout.historyIndex + 1) : [];
  const nextHistory = [...truncated, target].slice(-MAX_GROUP_POPOUT_HISTORY);
  return {
    ...popout,
    activeTarget: target,
    history: nextHistory,
    historyIndex: nextHistory.length - 1,
    recentTargets: recordRecentGroupTarget(popout.recentTargets, target),
  };
}

/** Switches what a group pop-out window displays without touching the main window's route. */
export function setGroupPopoutTarget(
  popoutKey: string,
  target: GroupPopoutTarget | null,
  options?: { readonly replace?: boolean | undefined },
): void {
  const existing = findGroupPopoutByKey(popoutKey);
  if (!existing || groupPopoutTargetsEqual(existing.activeTarget, target)) return;
  useThreadPopoutStore.setState((state) => {
    const nextPopouts = state.popouts.map((popout) =>
      popout.kind === "group" && popout.key === popoutKey
        ? withGroupPopoutTarget(popout, target, options)
        : popout,
    );
    return {
      popouts: nextPopouts,
      citations: pruneReleasedCitations(state.popouts, nextPopouts, state.citations),
    };
  });
  syncPersistedPopouts();
}

/**
 * Steps backward (`-1`) or forward (`1`) through a group pop-out window's own navigation history,
 * skipping entries that `resolveTarget` marks stale or outside the window.
 */
export function navigateGroupPopoutHistory(
  popoutKey: string,
  direction: -1 | 1,
  resolveTarget: (target: GroupPopoutTarget) => GroupPopoutTarget | null,
): GroupPopoutTarget | null {
  const existing = findGroupPopoutByKey(popoutKey);
  if (!existing || existing.history.length === 0) return null;
  let nextIndex = existing.historyIndex + direction;
  let resolved: GroupPopoutTarget | null = null;
  while (nextIndex >= 0 && nextIndex < existing.history.length) {
    const candidate = resolveTarget(existing.history[nextIndex]!);
    if (candidate !== null && !groupPopoutTargetsEqual(candidate, existing.activeTarget)) {
      resolved = candidate;
      break;
    }
    nextIndex += direction;
  }
  if (resolved === null) return null;
  const target = resolved;
  const landedIndex = nextIndex;
  useThreadPopoutStore.setState((state) => {
    const nextPopouts = state.popouts.map((popout) => {
      if (popout.kind !== "group" || popout.key !== popoutKey) return popout;
      const nextHistory = popout.history.map((entry, index) =>
        index === landedIndex ? target : entry,
      );
      return {
        ...popout,
        activeTarget: target,
        history: nextHistory,
        historyIndex: landedIndex,
        recentTargets: recordRecentGroupTarget(popout.recentTargets, target),
      };
    });
    return {
      popouts: nextPopouts,
      citations: pruneReleasedCitations(state.popouts, nextPopouts, state.citations),
    };
  });
  syncPersistedPopouts();
  return target;
}

/**
 * Steps to the next (`1`) or previous (`-1`) recently visited target within a group pop-out window.
 */
export function cycleGroupPopoutRecentTarget(
  popoutKey: string,
  direction: 1 | -1,
  resolveTarget: (target: GroupPopoutTarget) => GroupPopoutTarget | null,
): GroupPopoutTarget | null {
  const existing = findGroupPopoutByKey(popoutKey);
  if (!existing) return null;
  const validTargets: GroupPopoutTarget[] = [];
  for (const entry of existing.recentTargets) {
    const candidate = resolveTarget(entry);
    if (
      candidate !== null &&
      !validTargets.some((kept) => sameGroupPopoutTargetIdentity(kept, candidate))
    ) {
      validTargets.push(candidate);
    }
  }
  if (validTargets.length < 2) return null;
  const currentIndex =
    existing.activeTarget === null
      ? -1
      : validTargets.findIndex((entry) =>
          sameGroupPopoutTargetIdentity(entry, existing.activeTarget!),
        );
  const nextIndex =
    currentIndex === -1
      ? direction === 1
        ? 0
        : validTargets.length - 1
      : (currentIndex + direction + validTargets.length) % validTargets.length;
  const target = validTargets[nextIndex]!;
  setGroupPopoutTarget(popoutKey, target);
  return target;
}

/** Switches a group pop-out window's sidebar between grouped sections and a flat top-down list. */
export function setGroupPopoutGrouped(popoutKey: string, groupByGroups: boolean): void {
  useThreadPopoutStore.setState((state) => {
    const existing = state.popouts.find((popout) => popout.key === popoutKey);
    if (!existing || existing.kind !== "group" || existing.groupByGroups === groupByGroups) {
      return state;
    }
    return {
      popouts: state.popouts.map((popout) =>
        popout.key === popoutKey && popout.kind === "group" ? { ...popout, groupByGroups } : popout,
      ),
    };
  });
  syncPersistedPopouts();
}

function setGroupPopoutFullscreen(key: string, isFullscreen: boolean): void {
  useThreadPopoutStore.setState((state) => {
    const existing = state.popouts.find((popout) => popout.key === key);
    if (!existing || existing.kind !== "group" || existing.isFullscreen === isFullscreen) {
      return state;
    }
    return {
      popouts: state.popouts.map((popout) =>
        popout.key === key && popout.kind === "group" ? { ...popout, isFullscreen } : popout,
      ),
    };
  });
}

/** Raises the pop-out window owning `groupId` (optionally selecting a thread or draft inside it). */
export function revealGroupPopout(groupId: string, target?: GroupPopoutTarget): boolean {
  const popout = findGroupPopout(groupId);
  if (!popout) return false;
  if (target !== undefined) setGroupPopoutTarget(popout.key, target);
  void window.desktopBridge?.revealThreadPopout(popout.name);
  return true;
}

/** Raises a group pop-out window by key (optionally selecting a thread or draft inside it). */
export function revealGroupPopoutByKey(popoutKey: string, target?: GroupPopoutTarget): boolean {
  const popout = findGroupPopoutByKey(popoutKey);
  if (!popout) return false;
  if (target !== undefined) setGroupPopoutTarget(popout.key, target);
  void window.desktopBridge?.revealThreadPopout(popout.name);
  return true;
}

/**
 * Adds `group` to an existing open or snoozed group pop-out window (moving it atomically from any
 * other open or snoozed group pop-out that currently owns it). Returns false if `popoutKey` is not
 * found.
 */
export function addGroupToPopout(
  popoutKey: string,
  group: ThreadGroup,
  options?: {
    readonly target?: GroupPopoutTarget | undefined;
    readonly sourceNextTarget?: GroupPopoutTarget | null | undefined;
  },
): boolean {
  const dest = findAnyGroupPopoutByKey(popoutKey);
  if (!dest) return false;
  if (dest.groups.some((entry) => entry.id === group.id)) {
    if (!isSnoozedPopout(dest)) {
      if (options?.target !== undefined) setGroupPopoutTarget(dest.key, options.target);
      void globalThis.window?.desktopBridge?.revealThreadPopout(dest.name);
    } else if (options?.target !== undefined) {
      useThreadPopoutStore.setState((state) => ({
        snoozedPopouts: state.snoozedPopouts.map((entry) =>
          entry.kind === "group" && entry.key === dest.key
            ? {
                ...entry,
                activeTarget: options.target ?? null,
                activeDraftId: options.target?.kind === "draft" ? options.target.draftId : null,
              }
            : entry,
        ),
      }));
      syncPersistedPopouts();
    }
    return true;
  }
  openingGroupCancel.get(group.id)?.();
  let closingSource: GroupThreadPopout | null = null;
  useThreadPopoutStore.setState((state) => {
    const nextPopouts: ThreadPopout[] = [];
    const nextSnoozed: SnoozedPopout[] = [];
    let removedSourceKey: string | null = null;
    for (const popout of state.popouts) {
      if (popout.kind === "group" && popout.key === popoutKey) {
        const updated =
          options?.target !== undefined ? withGroupPopoutTarget(popout, options.target) : popout;
        nextPopouts.push({
          ...updated,
          groups: [...popout.groups, group],
        });
        continue;
      }
      if (popout.kind === "group" && popout.groups.some((entry) => entry.id === group.id)) {
        const remaining = popout.groups.filter((entry) => entry.id !== group.id);
        if (remaining.length === 0) {
          closingSource = popout;
          removedSourceKey = popout.key;
          continue;
        }
        const updated =
          options?.sourceNextTarget !== undefined
            ? withGroupPopoutTarget(popout, options.sourceNextTarget)
            : popout;
        nextPopouts.push({
          ...updated,
          groups: remaining,
        });
        continue;
      }
      nextPopouts.push(popout);
    }
    for (const entry of state.snoozedPopouts) {
      if (entry.kind === "group" && entry.key === popoutKey) {
        const nextActiveTarget =
          options?.target !== undefined ? options.target : entry.activeTarget;
        nextSnoozed.push({
          ...entry,
          groups: [...entry.groups, group],
          activeTarget: nextActiveTarget,
          activeDraftId:
            nextActiveTarget?.kind === "draft"
              ? nextActiveTarget.draftId
              : options?.target !== undefined
                ? null
                : entry.activeDraftId,
        });
        continue;
      }
      if (entry.kind === "group" && entry.groups.some((candidate) => candidate.id === group.id)) {
        const remaining = entry.groups.filter((candidate) => candidate.id !== group.id);
        if (remaining.length === 0) continue;
        const nextActiveTarget =
          options?.sourceNextTarget !== undefined ? options.sourceNextTarget : entry.activeTarget;
        nextSnoozed.push({
          ...entry,
          groups: remaining,
          activeTarget: nextActiveTarget,
          activeDraftId:
            nextActiveTarget?.kind === "draft"
              ? nextActiveTarget.draftId
              : options?.sourceNextTarget !== undefined
                ? null
                : entry.activeDraftId,
        });
        continue;
      }
      nextSnoozed.push(entry);
    }
    return {
      popouts: nextPopouts,
      snoozedPopouts: nextSnoozed,
      pendingRestore: dedupePendingRestore(nextPopouts, state.pendingRestore, nextSnoozed),
      citations: pruneReleasedCitations(state.popouts, nextPopouts, state.citations),
      workingKey: state.workingKey === removedSourceKey ? null : state.workingKey,
    };
  });
  syncPersistedPopouts();
  if (closingSource !== null) {
    const sourceToClose: GroupThreadPopout = closingSource;
    sourceToClose.stopMirroringStyles();
    sourceToClose.window.close();
  }
  if (!isSnoozedPopout(dest)) {
    void globalThis.window?.desktopBridge?.revealThreadPopout(dest.name);
  }
  return true;
}

/**
 * Removes `groupId` from the open or snoozed group pop-out window `popoutKey`. Closes/drops the
 * window if `groupId` was its last group; otherwise keeps the window with its remaining groups.
 */
export function removeGroupFromPopout(
  popoutKey: string,
  groupId: string,
  nextTarget?: GroupPopoutTarget | null,
): void {
  const popout = findAnyGroupPopoutByKey(popoutKey);
  if (!popout || !popout.groups.some((entry) => entry.id === groupId)) return;
  if (popout.groups.length <= 1) {
    closeGroupPopoutWindow(popout.key);
    return;
  }
  if (isSnoozedPopout(popout)) {
    useThreadPopoutStore.setState((state) => ({
      snoozedPopouts: state.snoozedPopouts.map((entry) => {
        if (entry.kind !== "group" || entry.key !== popoutKey) return entry;
        const nextActiveTarget = nextTarget !== undefined ? nextTarget : entry.activeTarget;
        return {
          ...entry,
          groups: entry.groups.filter((group) => group.id !== groupId),
          activeTarget: nextActiveTarget,
          activeDraftId:
            nextActiveTarget?.kind === "draft"
              ? nextActiveTarget.draftId
              : nextTarget !== undefined
                ? null
                : entry.activeDraftId,
        };
      }),
    }));
    syncPersistedPopouts();
    return;
  }
  useThreadPopoutStore.setState((state) => {
    const nextPopouts = state.popouts.map((entry) => {
      if (entry.kind !== "group" || entry.key !== popoutKey) return entry;
      const updated = nextTarget !== undefined ? withGroupPopoutTarget(entry, nextTarget) : entry;
      return {
        ...updated,
        groups: entry.groups.filter((group) => group.id !== groupId),
      };
    });
    return {
      popouts: nextPopouts,
      citations: pruneReleasedCitations(state.popouts, nextPopouts, state.citations),
    };
  });
  syncPersistedPopouts();
}

interface WindowControlsOverlay extends EventTarget {
  readonly visible: boolean;
}

function windowControlsOverlayOf(view: Window | null): WindowControlsOverlay | undefined {
  const navigator: (Navigator & { windowControlsOverlay?: WindowControlsOverlay }) | undefined =
    view?.navigator;
  return navigator?.windowControlsOverlay;
}

/**
 * Copies this page's styles and root attributes into `child`, and keeps them current. The `wco`
 * class is the child's own: each window reports whether its native buttons cover its page.
 */
function mirrorDocumentStyles(child: Document): () => void {
  const copies = new Map<Node, Node>();
  const overlay = windowControlsOverlayOf(child.defaultView);
  const syncHead = () => {
    const sources = document.head.querySelectorAll('style, link[rel="stylesheet"]');
    const live = new Set<Node>(sources);
    for (const [source, copy] of copies) {
      if (live.has(source)) continue;
      copy.parentNode?.removeChild(copy);
      copies.delete(source);
    }
    for (const source of sources) {
      const previous = copies.get(source);
      if (previous?.textContent === source.textContent) continue;
      const copy = child.importNode(source, true);
      if (previous) previous.parentNode?.replaceChild(copy, previous);
      else child.head.appendChild(copy);
      copies.set(source, copy);
    }
  };
  const syncRoot = () => {
    const source = document.documentElement;
    for (const name of child.documentElement.getAttributeNames()) {
      if (!source.hasAttribute(name)) child.documentElement.removeAttribute(name);
    }
    for (const name of source.getAttributeNames()) {
      child.documentElement.setAttribute(name, source.getAttribute(name) ?? "");
    }
    child.documentElement.classList.toggle("wco", overlay?.visible === true);
  };
  syncHead();
  syncRoot();
  // A theme's own CSS is a constructed sheet, which only the document that made it can use.
  const view = child.defaultView;
  const themeCopy = view ? new view.CSSStyleSheet() : null;
  const syncThemeCss = () => themeCopy?.replaceSync(readAppliedThemeCss());
  if (themeCopy) child.adoptedStyleSheets = [themeCopy];
  syncThemeCss();
  const stopThemeCss = subscribeThemeCss(syncThemeCss);
  const headObserver = new MutationObserver(syncHead);
  headObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
  const rootObserver = new MutationObserver(syncRoot);
  rootObserver.observe(document.documentElement, { attributes: true });
  overlay?.addEventListener("geometrychange", syncRoot);
  return () => {
    headObserver.disconnect();
    rootObserver.disconnect();
    overlay?.removeEventListener("geometrychange", syncRoot);
    stopThemeCss();
  };
}

/**
 * Marks the pop-out's body while macOS draws its window buttons over the page, which it does
 * except in full screen. Used by single-thread pop-outs (no sidebar); group pop-outs subscribe
 * synchronously to the same event and store fullscreen state on their pop-out entry.
 */
function trackWindowButtons(child: Document, name: string): () => void {
  if (!isMacPlatform(navigator.platform)) return () => {};
  child.body.toggleAttribute("data-popout-window-buttons", true);
  const onChange = window.desktopBridge?.onWindowFullscreenStateChange;
  if (typeof onChange !== "function") return () => {};
  return onChange((fullscreen) => {
    child.body.toggleAttribute("data-popout-window-buttons", !fullscreen);
    child.body.toggleAttribute("data-window-fullscreen", fullscreen);
  }, name);
}

/**
 * A node made by another window's document is not an instance of this page's `Element`, which
 * breaks `instanceof` checks across the app and its libraries. React, and libraries that portal
 * into a node of their own, make nodes with the document they draw in. The pop-out's document
 * makes them with this page's document instead, and adopts them when they are inserted.
 */
function makeNodesWithThisDocument(child: Document): void {
  Object.defineProperties(child, {
    createElement: { value: document.createElement.bind(document) },
    createElementNS: { value: document.createElementNS.bind(document) },
    createTextNode: { value: document.createTextNode.bind(document) },
    createComment: { value: document.createComment.bind(document) },
    createDocumentFragment: { value: document.createDocumentFragment.bind(document) },
  });
}

function createPopoutContainer(child: Document): HTMLElement {
  const container = document.createElement("div");
  child.body.appendChild(container);
  return container;
}

/**
 * The packaged app loads its styles from files. A chat drawn before they arrive is measured
 * unstyled, and the timeline keeps the widest width it has measured.
 */
function stylesLoaded(child: Document): Promise<unknown> {
  const pending = [
    ...child.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
  ].filter((link) => link.sheet === null);
  return Promise.all(
    pending.map(
      (link) =>
        new Promise((resolve) => {
          link.addEventListener("load", resolve, { once: true });
          link.addEventListener("error", resolve, { once: true });
        }),
    ),
  );
}

const opening = new Set<string>();
// One entry for each open that is still waiting. `closeAllThreadPopouts` calls them.
const cancelPendingOpens = new Set<() => void>();
// Tracks pending single-group window opens by groupId so double-clicks or addGroupToPopout coordinate cleanly.
const openingGroupCancel = new Map<string, () => void>();

export type PopoutOpenOutcome = "opened" | "already-open" | "cancelled" | "failed";

async function openPopoutWindow<
  TLoaded extends { readonly ensurePierreIconSprite: (doc: Document) => void },
>(input: {
  readonly key: string;
  readonly namePrefix: "t3-thread-popout" | "t3-group-popout";
  readonly trackButtons: boolean;
  readonly onPendingCancel?: ((cancel: () => void) => () => void) | undefined;
  readonly load: () => Promise<TLoaded>;
  readonly buildPopout: (
    base: Omit<PopoutWindowBase, "ChatView">,
    loaded: TLoaded,
    initialFullscreen: boolean,
  ) => ThreadPopout;
}): Promise<PopoutOpenOutcome> {
  const { key } = input;
  // A second request for the same pop-out can arrive while the first one waits.
  if (opening.has(key)) return "already-open";
  opening.add(key);
  let cancelled = false;
  // The window and its style mirror until the store lists them. An open that stops before then
  // closes both.
  let pending: { readonly window: Window; readonly stopMirroringStyles: () => void } | null = null;
  const cancel = () => {
    cancelled = true;
    pending?.window.close();
  };
  cancelPendingOpens.add(cancel);
  const unregisterPendingCancel = input.onPendingCancel?.(cancel);
  try {
    openedPopouts += 1;
    const name = `${input.namePrefix}:${openedPopouts}`;
    await window.desktopBridge?.allowThreadPopout(name);
    if (cancelled) return "cancelled";
    const child = window.open("about:blank", name, "popup");
    if (child === null) return "failed";
    makeNodesWithThisDocument(child.document);
    trackPenPresses(child.document);
    const stopMirroringDocument = mirrorDocumentStyles(child.document);
    // Subscribe synchronously after window.open so an initial macOS fullscreen message from
    // did-create-window is never missed while lazy modules and styles load.
    let initialFullscreen = false;
    let listed = false;
    const stopTrackingWindowButtons = input.trackButtons
      ? trackWindowButtons(child.document, name)
      : isMacPlatform(navigator.platform) &&
          typeof window.desktopBridge?.onWindowFullscreenStateChange === "function"
        ? window.desktopBridge.onWindowFullscreenStateChange((fullscreen) => {
            initialFullscreen = fullscreen;
            if (listed) setGroupPopoutFullscreen(key, fullscreen);
          }, name)
        : () => {};
    const stopMirroringStyles = () => {
      stopMirroringDocument();
      stopTrackingWindowButtons();
    };
    pending = { window: child, stopMirroringStyles };
    // A window closed while it gets ready never reports its styles as loaded.
    const closed = new Promise<"closed">((resolve) => {
      child.addEventListener("pagehide", () => resolve("closed"), { once: true });
    });
    // The chat loads here, with the first pop-out, so pages without one do not download it. It
    // must not load under Suspense instead: React holds a suspended tree back for a moment before
    // it shows it, and the composer's editor is destroyed when its first render is not shown at
    // once.
    const ready = await Promise.race([
      Promise.all([input.load(), stylesLoaded(child.document)]),
      closed,
    ]);
    if (ready === "closed" || cancelled || child.closed) return "cancelled";
    // The chat's file icons point at a sprite, which they find only in their own document.
    ready[0].ensurePierreIconSprite(child.document);
    const popout = input.buildPopout(
      {
        key,
        name,
        window: child,
        chat: createPopoutContainer(child.document),
        popups: createPopoutContainer(child.document),
        stopMirroringStyles,
      },
      ready[0],
      initialFullscreen,
    );
    listed = true;
    // The user closing the window returns its content to the main window.
    child.addEventListener("pagehide", () => closePopoutByKey(key));
    watchMainWindowFocus();
    watchMainWindowUnload();
    child.addEventListener("focus", () => useThreadPopoutStore.setState({ workingKey: key }));
    // A new window opens in front, but the user can leave it while the chat loads.
    useThreadPopoutStore.setState((state) => {
      const nextPopouts = [...state.popouts, popout];
      const nextSnoozed = dedupeSnoozedPopouts(nextPopouts, state.snoozedPopouts);
      return {
        popouts: nextPopouts,
        snoozedPopouts: nextSnoozed,
        pendingRestore: dedupePendingRestore(nextPopouts, state.pendingRestore, nextSnoozed),
        workingKey: child.document.hasFocus() ? key : state.workingKey,
      };
    });
    syncPersistedPopouts();
    pending = null;
    return "opened";
  } finally {
    // Also when the chat fails to load, which the caller reports.
    pending?.stopMirroringStyles();
    pending?.window.close();
    opening.delete(key);
    cancelPendingOpens.delete(cancel);
    unregisterPendingCancel?.();
  }
}

/** Restores a standalone thread pop-out and reports the exact open outcome. */
export async function restoreThreadPopout(
  threadRef: ScopedThreadRef,
  loadChat: () => Promise<typeof import("./components/threadPopoutChat")>,
): Promise<PopoutOpenOutcome> {
  const existing = findSingleThreadPopout(threadRef);
  if (existing) {
    void window.desktopBridge?.revealThreadPopout(existing.name);
    return "already-open";
  }
  const key = scopedThreadKey(threadRef);
  return openPopoutWindow({
    key,
    namePrefix: "t3-thread-popout",
    trackButtons: true,
    load: loadChat,
    buildPopout: (base, loaded) => ({
      ...base,
      kind: "thread",
      threadRef,
      ChatView: loaded.ChatView,
    }),
  });
}

/**
 * Opens the thread in its own window, or raises the one it already has. False when the window
 * could not be made; a request that another one overtakes is not a failure. `popOutThread`
 * reports a failure to the user.
 */
export async function openThreadPopout(
  threadRef: ScopedThreadRef,
  // The caller imports the chat. The EPUB preview page bundles this store too, and an import()
  // here makes Rolldown move the main page's modules into extra eagerly loaded chunks.
  loadChat: () => Promise<typeof import("./components/threadPopoutChat")>,
): Promise<boolean> {
  return (await restoreThreadPopout(threadRef, loadChat)) !== "failed";
}

/** Restores a group pop-out window and reports the exact open outcome. */
export async function restoreGroupsPopout(
  groups: ReadonlyArray<ThreadGroup>,
  initialTarget: GroupPopoutTarget | null,
  loadGroupPopout: () => Promise<typeof import("./components/threadPopoutGroup")>,
  options?: { readonly groupByGroups?: boolean | undefined },
): Promise<PopoutOpenOutcome> {
  const uniqueGroups: ThreadGroup[] = [];
  const seenIds = new Set<string>();
  for (const group of groups) {
    if (seenIds.has(group.id)) continue;
    seenIds.add(group.id);
    uniqueGroups.push(group);
  }
  if (uniqueGroups.length === 0) return "failed";
  if (uniqueGroups.length === 1) {
    const onlyGroup = uniqueGroups[0]!;
    if (revealGroupPopout(onlyGroup.id, initialTarget ?? undefined)) return "already-open";
    if (openingGroupCancel.has(onlyGroup.id)) return "already-open";
  }
  const availableGroups = uniqueGroups.filter(
    (group) => findGroupPopout(group.id) === undefined && !openingGroupCancel.has(group.id),
  );
  if (availableGroups.length === 0) return "already-open";
  const key = nextGroupPopoutKey();
  return openPopoutWindow({
    key,
    namePrefix: "t3-group-popout",
    trackButtons: false,
    onPendingCancel: (cancel) => {
      for (const group of availableGroups) openingGroupCancel.set(group.id, cancel);
      return () => {
        for (const group of availableGroups) {
          if (openingGroupCancel.get(group.id) === cancel) openingGroupCancel.delete(group.id);
        }
      };
    },
    load: loadGroupPopout,
    buildPopout: (base, loaded, initialFullscreen) => ({
      ...base,
      kind: "group",
      groups: availableGroups,
      activeTarget: initialTarget,
      history: initialTarget ? [initialTarget] : [],
      historyIndex: initialTarget ? 0 : -1,
      recentTargets: initialTarget ? [initialTarget] : [],
      groupByGroups: options?.groupByGroups ?? true,
      isFullscreen: initialFullscreen,
      ChatView: loaded.ChatView,
      GroupPopoutSidebar: loaded.GroupPopoutSidebar,
    }),
  });
}

/**
 * Opens one or more thread groups in a single pop-out window with a sidebar locked to those
 * groups, or raises the existing window when called with a single already-open group.
 */
async function openGroupsPopout(
  groups: ReadonlyArray<ThreadGroup>,
  initialTarget: GroupPopoutTarget | null,
  loadGroupPopout: () => Promise<typeof import("./components/threadPopoutGroup")>,
  options?: { readonly groupByGroups?: boolean | undefined },
): Promise<boolean> {
  return (await restoreGroupsPopout(groups, initialTarget, loadGroupPopout, options)) !== "failed";
}

/**
 * Opens a thread group in its own window with a sidebar locked to its owned group(s), or raises
 * the window that already owns it.
 */
export async function openGroupPopout(
  group: ThreadGroup,
  initialTarget: GroupPopoutTarget | null,
  loadGroupPopout: () => Promise<typeof import("./components/threadPopoutGroup")>,
): Promise<boolean> {
  return openGroupsPopout([group], initialTarget, loadGroupPopout);
}

/**
 * Closes an open pop-out window while keeping its thread or groups popped out (snoozed) so they
 * stay out of the main sidebar and can be reopened from the "Popped out" section (or automatically
 * when `snoozedUntil` elapses).
 */
export function snoozePopoutByKey(key: string, snoozedUntil?: string | null): boolean {
  const popout = useThreadPopoutStore.getState().popouts.find((entry) => entry.key === key);
  if (!popout) return false;
  const snoozedEntry = toSnoozedPopout(popout, snoozedUntil);
  useThreadPopoutStore.setState((state) => {
    const nextPopouts = state.popouts.filter((entry) => entry !== popout);
    const nextSnoozed = [
      ...state.snoozedPopouts.filter((entry) => entry.key !== snoozedEntry.key),
      snoozedEntry,
    ];
    return {
      popouts: nextPopouts,
      snoozedPopouts: nextSnoozed,
      pendingRestore: dedupePendingRestore(nextPopouts, state.pendingRestore, nextSnoozed),
      citations: pruneReleasedCitations(state.popouts, nextPopouts, state.citations),
      workingKey: state.workingKey === popout.key ? null : state.workingKey,
    };
  });
  syncPersistedPopouts();
  popout.stopMirroringStyles();
  popout.window.close();
  return true;
}

/** Updates or clears the scheduled wake time on an already-snoozed pop-out window. */
export function setSnoozedPopoutUntil(key: string, snoozedUntil: string | null): boolean {
  const existing = useThreadPopoutStore
    .getState()
    .snoozedPopouts.find((entry) => entry.key === key);
  if (!existing) return false;
  if ((existing.snoozedUntil ?? null) === snoozedUntil) return true;
  useThreadPopoutStore.setState((state) => ({
    snoozedPopouts: state.snoozedPopouts.map((entry) =>
      entry.key === key ? { ...entry, snoozedUntil } : entry,
    ),
  }));
  syncPersistedPopouts();
  return true;
}

/** Snoozes an open standalone thread pop-out window by thread reference. */
export function snoozeThreadPopout(
  threadRef: ScopedThreadRef,
  snoozedUntil?: string | null,
): boolean {
  const popout = findSingleThreadPopout(threadRef);
  return popout ? snoozePopoutByKey(popout.key, snoozedUntil) : false;
}

/** Snoozes an open group pop-out window by key. */
export function snoozeGroupPopoutWindow(popoutKey: string, snoozedUntil?: string | null): boolean {
  const popout = findGroupPopoutByKey(popoutKey);
  return popout ? snoozePopoutByKey(popout.key, snoozedUntil) : false;
}

function removeSnoozedPopoutByKey(key: string): void {
  const existing = useThreadPopoutStore
    .getState()
    .snoozedPopouts.find((entry) => entry.key === key);
  if (!existing) return;
  useThreadPopoutStore.setState((state) => ({
    snoozedPopouts: state.snoozedPopouts.filter((entry) => entry !== existing),
  }));
  syncPersistedPopouts();
}

function closePopoutByKey(key: string, options?: { readonly persist?: boolean }): void {
  const popout = useThreadPopoutStore.getState().popouts.find((entry) => entry.key === key);
  if (!popout) return;
  useThreadPopoutStore.setState((state) => {
    const nextPopouts = state.popouts.filter((entry) => entry !== popout);
    return {
      popouts: nextPopouts,
      citations: pruneReleasedCitations(state.popouts, nextPopouts, state.citations),
      workingKey: state.workingKey === popout.key ? null : state.workingKey,
    };
  });
  if (options?.persist !== false) {
    syncPersistedPopouts();
  }
  popout.stopMirroringStyles();
  popout.window.close();
}

/** Closes every pop-out without clearing saved windows so reloads and route unmounts restore them. */
export function closeAllThreadPopouts(): void {
  for (const cancel of cancelPendingOpens) cancel();
  for (const popout of useThreadPopoutStore.getState().popouts) {
    closePopoutByKey(popout.key, { persist: false });
  }
  useThreadPopoutStore.setState({ snoozedPopouts: [] });
}

/** Closes the thread's standalone pop-out (open or snoozed), returning it to the main window. */
export function closeThreadPopout(threadRef: ScopedThreadRef): void {
  const popout = findSingleThreadPopout(threadRef);
  if (popout) {
    closePopoutByKey(popout.key);
    return;
  }
  const snoozed = findSnoozedSingleThreadPopout(threadRef);
  if (snoozed) removeSnoozedPopoutByKey(snoozed.key);
}

/** Closes an entire group pop-out (open or snoozed) by key, returning all of its groups to the main window. */
export function closeGroupPopoutWindow(popoutKey: string): void {
  const popout = findGroupPopoutByKey(popoutKey);
  if (popout) {
    closePopoutByKey(popout.key);
    return;
  }
  removeSnoozedPopoutByKey(popoutKey);
}
