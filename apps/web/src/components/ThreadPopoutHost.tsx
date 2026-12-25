import { APP_DISPLAY_NAME } from "~/branding";
import { useBroadcastMode } from "~/hooks/useBroadcastMode";
import { useAtomValue } from "@effect/atom-react";
import {
  parseScopedThreadKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { isListedThreadLineage, type ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { type NavigateOptions, RouterContextProvider, useRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { T, Var, useGT, useMessages } from "gt-react";
import { type CSSProperties, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";

import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { dispatchCommandPalette, useCommandPaletteStore } from "../commandPaletteStore";
import { ComposerHandleContext } from "../composerHandleContext";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { isElectron } from "../env";
import {
  releaseThreadUndoShortcut,
  threadUndoClaimsShortcut,
  undoLatestThreadAction,
} from "../hooks/showThreadUndoNotice";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { useScratchProject } from "../hooks/useScratchProject";
import { useStartNewThreadPreset } from "../hooks/useStartNewThreadPreset";
import { getLocalStorageItem, removeLocalStorageItem } from "../hooks/useLocalStorage";
import { useClientSettings } from "../hooks/useSettings";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  isRichTextBoldShortcut,
  isSidebarToggleShortcut,
  resolveShortcutCommand,
  shortcutLabelForCommand,
  type ShortcutMatchContext,
} from "../keybindings";
import { isEditableFocused } from "../lib/editableFocus";
import { OwnerWindowContext, isElementOfAnyWindow, useOwnerWindow } from "../lib/ownerWindow";
import { usePopoutPanelHost } from "../lib/sideChatPane";
import {
  isBrowserSurfaceFocused,
  isPanelFindAvailable,
  isPreviewFocused,
} from "../lib/previewFocus";
import { isTerminalFocused } from "../lib/terminalFocus";
import { isMacPlatform } from "../lib/utils";
import {
  moveWorkspaceFocus,
  startWorkspaceFocusIn,
  workspaceAreaProps,
} from "../lib/workspaceFocus";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { newThreadPresetIdFromCommand } from "../newThreadPresets";
import { usePanelAnimationSettings } from "../panelAnimations";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import type { AppRouter } from "../router";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  type CommandHandlers,
  registerCommands,
  runMainWindowCommand,
} from "../shortcuts/dispatcher";
import {
  isThreadKnownRelatedTo,
  readThreadOwnerGroup,
  readThreadShell,
  useAnyEnvironmentHiding,
  useDelegatedUnderParent,
  useQuietThreadShell,
  useQuietThreadShells,
  useThreadOwnerGroup,
} from "../state/entities";
import { useConnectedEnvironmentIds } from "../state/environments";
import { environmentUnreachableAtom } from "../state/presentation";
import { newThreadPresetsAtom, primaryServerKeybindingsAtom } from "../state/server";
import { readEnvironmentScope } from "../state/session";
import {
  allEnabledShellsLiveAtom,
  allReachableShellsLiveAtom,
  liveShellEnvironmentIdsAtom,
  useEnvironmentShellStatus,
} from "../state/shell";
import { environmentThreadShells, threadFamilies, useEnvironmentThread } from "../state/threads";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import {
  addGroupToPopoutWindow,
  formatGroupPopoutLabel,
  releaseThreadForMainWindow,
  resolveGroupNewThreadProjectRef,
  resolveGroupScratchEnvironmentId,
  returnGroupFromPopout,
  revealOrWakeGroupPopout,
  revealOrWakeGroupPopoutByKey,
  revealOrWakeThreadPopout,
  selectGroupPopoutDraftIds,
  useReturnToMainWindow,
  wakeSnoozedGroupPopout,
  wakeSnoozedThreadPopout,
} from "../threadPopoutActions";
import {
  closeAllThreadPopouts,
  closeGroupPopoutWindow,
  closeThreadPopout,
  findGroupPopoutByKey,
  findPopoutByWindow,
  hydratePendingPopoutRestores,
  isSingleThreadPoppedOut,
  isSnoozedPopout,
  registerPopoutRouter,
  removeGroupFromPopout,
  restoreGroupsPopout,
  restoreThreadPopout,
  revealThreadPopout,
  setGroupPopoutGrouped,
  setGroupPopoutTarget,
  settlePendingPopoutRestore,
  snoozeGroupPopoutWindow,
  useDraftPopout,
  useGroupPopout,
  useSingleThreadPopout,
  useThreadPopout,
  useThreadPopoutStore,
  type GroupPopoutTarget,
  type GroupThreadPopout,
  type PersistedPopoutWindow,
  type SingleThreadPopout,
} from "../threadPopoutStore";
import {
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
  resolveThreadRouteTarget,
} from "../threadRoutes";
import type { ChatComposerHandle } from "./chat/ChatComposer";
import { registerOpenFavoriteEditorCommand } from "./chat/OpenInPickerShortcut";
import { ConfirmDialogHost } from "./ConfirmDialogHost";
import { QuitHoldOverlay } from "./QuitHoldOverlay";
import { dispatchPreviewAction, type PreviewAction } from "./preview/previewActionBus";
import {
  clampThreadSidebarWidth,
  resolveInitialThreadSidebarWidth,
  resolveThreadSidebarMaximumWidth,
  resolveThreadSidebarMinimumWidth,
  THREAD_MAIN_CONTENT_MIN_WIDTH,
  THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
} from "./threadSidebarWidth";
import { snoozeWakeLabel } from "./Sidebar.snooze";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { PortalContainerContext } from "./ui/portal-container";
import { SharedTooltipProvider, SharedTooltipTrigger } from "./ui/shared-tooltip";
import {
  Sidebar,
  SidebarInset,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useMobileSidebarSheetMounted,
  useSidebar,
} from "./ui/sidebar";

const MACOS_TRAFFIC_LIGHTS_LEFT_INSET = "var(--desktop-window-controls-inset, 90px)";
const GROUP_SIDEBAR_MIN_BRAND_WIDTH = 160;

function readInitialSidebarWidth(): number {
  try {
    return resolveInitialThreadSidebarWidth(
      getLocalStorageItem(THREAD_SIDEBAR_WIDTH_STORAGE_KEY, Schema.Finite),
    );
  } catch {
    return resolveInitialThreadSidebarWidth(null);
  }
}

/** Keeps an older settled thread mounted in shells while viewed in a group pop-out. */
function useGroupOpenThreadFamily(threadRef: ScopedThreadRef | null, missing: boolean) {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  const [mountedKey, setMountedKey] = useState<string | null>(null);
  const nextKey = missing || mountedKey === key ? key : null;
  if (nextKey !== mountedKey) setMountedKey(nextKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retains an older settled thread family in the shell registry while the group pop-out views it
  useEffect(() => {
    const ref = mountedKey === null ? null : parseScopedThreadKey(mountedKey);
    if (ref === null) return;
    return threadFamilies.mount(appAtomRegistry, ref.environmentId, ref.threadId);
  }, [mountedKey]);
}

function readGroupPanelsOpen(threadRef: ScopedThreadRef | null) {
  if (threadRef === null) {
    return { terminalOpen: false, previewOpen: false, rightPanelOpen: false };
  }
  const rightPanelState = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    threadRef,
  );
  const activeSurface = rightPanelState.isOpen
    ? (rightPanelState.surfaces.find((surface) => surface.id === rightPanelState.activeSurfaceId) ??
      null)
    : null;
  return {
    terminalOpen: selectThreadTerminalUiState(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
      threadRef,
    ).terminalOpen,
    previewOpen: activeSurface?.kind === "preview",
    rightPanelOpen: rightPanelState.isOpen,
  };
}

/**
 * The router as a pop-out window uses it. The app has one router, and its location is what the
 * main window shows, so a pop-out never follows it. Going somewhere from a pop-out stays inside a
 * group pop-out when the destination belongs to that group, raises another pop-out when one owns
 * the destination, or else brings the main window forward and navigates it there.
 */
export function createPopoutRouter(
  router: AppRouter,
  owner:
    | { readonly kind: "thread"; readonly threadRef: ScopedThreadRef }
    | { readonly kind: "group"; readonly popoutKey: string },
): AppRouter {
  const navigate = (options: NavigateOptions) => {
    const location = router.buildLocation(options);
    // Only the main window reads a quote from the URL hash. `openAssistantCitation` hands a quote
    // whose thread is popped out to that window before it gets here.
    if (location.hash === "") {
      const ownerPopout =
        owner.kind === "group" ? findGroupPopoutByKey(owner.popoutKey) : undefined;
      const ownsGroup = (id: string) =>
        ownerPopout !== undefined && ownerPopout.groups.some((group) => group.id === id);
      const matched = router.matchRoutes(location).at(-1);
      const routeTarget = resolveThreadRouteTarget(
        (matched?.params as Partial<Record<"environmentId" | "threadId" | "draftId", string>>) ??
          {},
      );
      if (routeTarget?.kind === "draft") {
        const draftSession = useComposerDraftStore.getState().getDraftSession(routeTarget.draftId);
        const draftGroupId = draftSession?.group?.id ?? null;
        if (draftSession !== null && draftGroupId !== null) {
          const draftTarget: GroupPopoutTarget = {
            kind: "draft",
            draftId: routeTarget.draftId,
            threadRef:
              draftSession.promotedTo ??
              scopeThreadRef(draftSession.environmentId, draftSession.threadId),
          };
          if (ownerPopout !== undefined && ownsGroup(draftGroupId)) {
            setGroupPopoutTarget(ownerPopout.key, draftTarget);
            return Promise.resolve();
          }
          if (revealOrWakeGroupPopout(draftGroupId, draftTarget)) {
            return Promise.resolve();
          }
        }
      } else if (routeTarget?.kind === "server") {
        const { threadRef } = routeTarget;
        if (isSingleThreadPoppedOut(threadRef)) {
          revealOrWakeThreadPopout(threadRef);
          return Promise.resolve();
        }
        const ownerGroupId =
          readThreadOwnerGroup(threadRef)?.id ??
          useComposerDraftStore.getState().getDraftThreadByRef(threadRef)?.group?.id ??
          null;
        if (ownerPopout !== undefined && ownerGroupId !== null && ownsGroup(ownerGroupId)) {
          setGroupPopoutTarget(ownerPopout.key, { kind: "server", threadRef });
          return Promise.resolve();
        }
        if (
          ownerGroupId !== null &&
          revealOrWakeGroupPopout(ownerGroupId, { kind: "server", threadRef })
        ) {
          return Promise.resolve();
        }
        if (
          ownerPopout !== undefined &&
          ownerGroupId === null &&
          ownerPopout.activeTarget !== null &&
          isThreadKnownRelatedTo(ownerPopout.activeTarget.threadRef, threadRef)
        ) {
          setGroupPopoutTarget(ownerPopout.key, { kind: "server", threadRef });
          return Promise.resolve();
        }
      }
    }
    void window.desktopBridge?.revealWindow();
    return router.navigate(options);
  };
  const popoutRouter = Object.create(router, { navigate: { value: navigate } }) as AppRouter;
  registerPopoutRouter(popoutRouter, router, () =>
    owner.kind === "thread"
      ? { kind: "server", threadRef: owner.threadRef }
      : (findGroupPopoutByKey(owner.popoutKey)?.activeTarget ?? null),
  );
  return popoutRouter;
}

// Palette overlays mount in the active pop-out window via DialogWindow, so they must not raise the main window.
const POPOUT_IN_WINDOW_OVERLAY_COMMANDS = [
  "commandPalette.toggle",
  "filePicker.toggle",
  "projectSearch.toggle",
  "theme.select",
  "chat.newFromPreset",
] as const satisfies ReadonlyArray<KeybindingCommand>;

// The app-wide commands a single-thread pop-out has no place for. Their keys bring the main window forward.
const SINGLE_POPOUT_MAIN_WINDOW_COMMANDS = [
  "chat.new",
  "chat.newLocal",
  "chat.newWithoutProject",
  "usage.open",
  "themeEditor.toggle",
  "view.reopenClosed",
] as const satisfies ReadonlyArray<KeybindingCommand>;

// In a group pop-out, main-only routes still bring the main window forward; palette overlays and
// new-thread shortcuts stay inside the pop-out window.
const GROUP_POPOUT_MAIN_WINDOW_COMMANDS = [
  "usage.open",
  "themeEditor.toggle",
  "view.reopenClosed",
] as const satisfies ReadonlyArray<KeybindingCommand>;

const POPOUT_MODIFIER_KEYS = new Set(["Alt", "Control", "Meta", "Shift"]);

/**
 * A pop-out window's own keys and focus: moving between its areas, preview controls, thread undo,
 * in-window palette overlays, and main-only commands. The chat registers its thread's commands itself.
 */
function startPopoutWindow(
  view: Window,
  options?: {
    readonly onNewThreadInGroup?: (mode: "project" | "scratch") => boolean;
    readonly onNewThreadPresetInGroup?: (presetId: string) => boolean;
    readonly readContext?: () => Partial<ShortcutMatchContext>;
    readonly readEnvironmentId?: () => EnvironmentId | null;
  },
): () => void {
  const readContext = () => ({
    usagePageOpen: false,
    ...options?.readContext?.(),
  });
  const canOperatePreview = () => {
    const environmentId = options?.readEnvironmentId?.() ?? null;
    return environmentId !== null && readEnvironmentScope(environmentId, AuthPreviewOperateScope);
  };
  const syncWorkingPopout = () => {
    const popout = findPopoutByWindow(view);
    if (popout && useThreadPopoutStore.getState().workingKey !== popout.key) {
      useThreadPopoutStore.setState({ workingKey: popout.key });
    }
  };
  const commands: CommandHandlers = {};
  for (const command of POPOUT_IN_WINDOW_OVERLAY_COMMANDS) {
    commands[command] = (event) => {
      syncWorkingPopout();
      if (!runMainWindowCommand(command, event)) return false;
    };
  }
  const forwarded = options?.onNewThreadInGroup
    ? GROUP_POPOUT_MAIN_WINDOW_COMMANDS
    : SINGLE_POPOUT_MAIN_WINDOW_COMMANDS;
  for (const command of forwarded) {
    commands[command] = (event) => {
      if (!runMainWindowCommand(command, event)) return false;
      void window.desktopBridge?.revealWindow();
    };
  }
  commands["appearance.cycle"] = (event) => {
    if (!runMainWindowCommand("appearance.cycle", event)) return false;
  };
  if (options?.onNewThreadInGroup) {
    const startInGroup = (mode: "project" | "scratch") => (event: KeyboardEvent) => {
      if (isCommandPaletteOpen(view)) return false;
      if (event.repeat) return;
      syncWorkingPopout();
      if (!options.onNewThreadInGroup?.(mode)) return false;
      event.preventDefault();
      event.stopPropagation();
    };
    commands["chat.new"] = startInGroup("project");
    commands["chat.newLocal"] = startInGroup("project");
    commands["chat.newWithoutProject"] = startInGroup("scratch");
  }
  const previewCommand = (action: PreviewAction) => (event: KeyboardEvent) => {
    if (!isBrowserSurfaceFocused(view.document)) return false;
    event.preventDefault();
    event.stopPropagation();
    if (canOperatePreview()) dispatchPreviewAction(action, view);
  };
  // The main window's handler acts on the thread of its route. This window's panel hears the
  // action instead, and checks what the user may do.
  commands["preview.toggle"] = (event) => {
    event.preventDefault();
    event.stopPropagation();
    dispatchPreviewAction("toggle-panel", view);
  };
  commands["preview.refresh"] = previewCommand("refresh");
  commands["preview.focusUrl"] = previewCommand("focus-url");
  commands["preview.zoomIn"] = previewCommand("zoom-in");
  commands["preview.zoomOut"] = previewCommand("zoom-out");
  commands["preview.resetZoom"] = previewCommand("reset-zoom");
  commands["preview.find"] = (event) => {
    if (!isPanelFindAvailable(view.document) || !canOperatePreview()) return false;
    event.preventDefault();
    event.stopPropagation();
    dispatchPreviewAction("find", view);
  };
  const moveFocus = (direction: 1 | -1) => (event: KeyboardEvent) => {
    if (event.isComposing) return false;
    event.preventDefault();
    event.stopPropagation();
    moveWorkspaceFocus(direction, undefined, view.document);
  };
  let heldUndoKey: string | null = null;
  const onInput = () => {
    releaseThreadUndoShortcut();
  };
  view.addEventListener("input", onInput, true);
  const stops = [
    startWorkspaceFocusIn(view.document),
    registerCommands(commands, {
      view,
      context: readContext,
      fallback: (command) => {
        const presetId = newThreadPresetIdFromCommand(command);
        if (presetId === null) return undefined;
        if (options?.onNewThreadPresetInGroup) {
          return (event) => {
            if (isCommandPaletteOpen(view)) return false;
            if (event.repeat) return;
            syncWorkingPopout();
            if (!options.onNewThreadPresetInGroup?.(presetId)) return false;
            event.preventDefault();
            event.stopPropagation();
          };
        }
        return (event) => {
          if (!runMainWindowCommand(command, event)) return false;
          void window.desktopBridge?.revealWindow();
        };
      },
    }),
    // Capture phase, so the key also leaves widgets that swallow keys, such as the terminal.
    registerCommands(
      {
        "workspace.focusNext": moveFocus(1),
        "workspace.focusPrevious": moveFocus(-1),
        "threadSwitcher.toggle": (event) => {
          syncWorkingPopout();
          if (!runMainWindowCommand("threadSwitcher.toggle", event)) return false;
        },
      },
      { view, capture: true, context: readContext },
    ),
    registerOpenFavoriteEditorCommand(view),
    // Child search overlays (file picker, project search) return to the palette on Escape;
    // the thread switcher is a quick jump, so Escape closes it outright.
    registerCommands(
      {},
      {
        view,
        capture: true,
        onKeyDown: (event) => {
          if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return false;
          if (!isCommandPaletteOpen(view)) return false;
          const { open, mode } = useCommandPaletteStore.getState();
          if (!open || mode === "command" || mode === "threads") return false;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) dispatchCommandPalette({ _tag: "BackToCommand" });
          return true;
        },
      },
    ),
    registerCommands(
      {},
      {
        view,
        capture: true,
        onKeyDown: (event) => {
          if (event.repeat) {
            if (event.code !== heldUndoKey) return false;
            event.preventDefault();
            event.stopPropagation();
            return true;
          }
          if (!POPOUT_MODIFIER_KEYS.has(event.key)) heldUndoKey = null;
          const command = resolveShortcutCommand(
            event,
            appAtomRegistry.get(primaryServerKeybindingsAtom),
            {
              matchCommand: (candidate) => candidate === "thread.undo",
              readContext: () => ({
                terminalFocus: isTerminalFocused(view.document),
                previewFocus: isPreviewFocused(view.document),
                ...readContext(),
                editableFocus: isEditableFocused(event.target) && !threadUndoClaimsShortcut(),
                modelPickerOpen: isModelPickerOpen(view.document),
              }),
            },
          );
          if (command !== "thread.undo") {
            if (!POPOUT_MODIFIER_KEYS.has(event.key)) releaseThreadUndoShortcut();
            return false;
          }
          if (isCommandPaletteOpen(view) || isModelPickerOpen(view.document)) return false;
          if (!undoLatestThreadAction()) return false;
          heldUndoKey = event.code;
          event.preventDefault();
          event.stopPropagation();
          return true;
        },
      },
    ),
    () => view.removeEventListener("input", onInput, true),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}

function pickGroupFallbackTarget(
  members: readonly EnvironmentThreadShell[],
  firstGroupDraft: { readonly draftId: DraftId; readonly threadRef: ScopedThreadRef } | null,
): GroupPopoutTarget | null {
  const preferred =
    members.find(
      (thread) =>
        thread.settledOverride !== "settled" &&
        !isSingleThreadPoppedOut(scopeThreadRef(thread.environmentId, thread.id)),
    ) ??
    members.find((thread) => thread.settledOverride !== "settled") ??
    members[0];
  if (preferred) {
    return { kind: "server", threadRef: scopeThreadRef(preferred.environmentId, preferred.id) };
  }
  return firstGroupDraft
    ? { kind: "draft", draftId: firstGroupDraft.draftId, threadRef: firstGroupDraft.threadRef }
    : null;
}

function SingleThreadPopoutWindow({ popout }: { readonly popout: SingleThreadPopout }) {
  const { threadRef, ChatView } = popout;
  const router = useRouter();
  const [popoutRouter] = useState(() => createPopoutRouter(router, { kind: "thread", threadRef }));
  const shell = useQuietThreadShell(threadRef);
  const shellStatus = useEnvironmentShellStatus(threadRef.environmentId);
  // An archived or deleted thread leaves the shell, so its own detail says which it was.
  const unlistedDetail = useEnvironmentThread(
    shell === null ? threadRef.environmentId : null,
    shell === null ? threadRef.threadId : null,
  );
  const hidden = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom).has(
    threadKey(threadRef),
  );
  // The thread route leaves a thread for the same reasons.
  const gone =
    hidden ||
    resolveThreadRouteRenderState({
      bootstrapComplete: isThreadRouteSnapshotAuthoritative(shellStatus),
      serverThreadExists: shell !== null,
      serverThreadDeleted: shell?.deletedAt != null,
      unlistedThreadDetail: unlistedDetail,
      draftThreadExists: false,
    }) === "missing";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the native window once its thread is deleted, archived or hidden by a tag filter
  useEffect(() => {
    if (gone) closeThreadPopout(threadRef);
  }, [gone, threadRef]);
  const readPopoutContext = useStableCallback(() => ({
    ...readGroupPanelsOpen(threadRef),
    draftThreadRoute: false,
  }));
  const readPopoutEnvironmentId = useStableCallback(() => threadRef.environmentId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the pop-out window's key scopes and area focus, and stops them when it closes
  useEffect(
    () =>
      startPopoutWindow(popout.window, {
        readContext: readPopoutContext,
        readEnvironmentId: readPopoutEnvironmentId,
      }),
    [popout.window, readPopoutContext, readPopoutEnvironmentId],
  );
  const panelAnimations = usePanelAnimationSettings();
  const broadcasting = useBroadcastMode(popout.window);
  const composerRef = useRef<ChatComposerHandle | null>(null);

  if (gone) return null;
  return createPortal(
    <div
      className="flex h-dvh min-h-0 flex-col bg-background text-foreground"
      data-panel-animations={panelAnimations.active ? "true" : "false"}
      style={{ "--panel-animation-duration": `${panelAnimations.durationMs}ms` } as CSSProperties}
    >
      {/* React moves a title to the head of the document it is drawn in: the native window's name. */}
      <title>{broadcasting ? APP_DISPLAY_NAME : shell?.title}</title>
      <RouterContextProvider router={popoutRouter}>
        <OwnerWindowContext value={popout.window}>
          <PortalContainerContext value={popout.popups}>
            <ConfirmDialogHost />
            <SharedTooltipProvider>
              <ComposerHandleContext value={composerRef}>
                <ChatView
                  environmentId={threadRef.environmentId}
                  threadId={threadRef.threadId}
                  routeKind="server"
                />
              </ComposerHandleContext>
            </SharedTooltipProvider>
          </PortalContainerContext>
        </OwnerWindowContext>
      </RouterContextProvider>
      <QuitHoldOverlay />
    </div>,
    popout.chat,
  );
}

function GroupPopoutSidebarControl({
  popoutKey,
  view,
  activeThreadRef,
}: {
  readonly popoutKey: string;
  readonly view: Window;
  readonly activeThreadRef: ScopedThreadRef | null;
}) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { toggleSidebar } = useSidebar();
  const mobileSidebarSheetMounted = useMobileSidebarSheetMounted();
  const shortcutLabel = shortcutLabelForCommand(keybindings, "sidebar.toggle");
  const readPanelsOpen = useStableCallback(() => readGroupPanelsOpen(activeThreadRef));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens on the pop-out window so Mod+B toggles only this window's group sidebar
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (isElementOfAnyWindow(event.target) && event.target.closest("[data-keybinding-capture]")) {
        return;
      }
      if (
        isRichTextBoldShortcut(event, view.getSelection()) &&
        isElementOfAnyWindow(event.target) &&
        event.target.closest('[data-composer-rich-text="true"]')
      ) {
        return;
      }
      if (
        !isSidebarToggleShortcut(event, keybindings, {
          readContext: () => ({
            terminalFocus: isTerminalFocused(view.document),
            previewFocus: isPreviewFocused(view.document),
            ...readPanelsOpen(),
            usagePageOpen: false,
          }),
        })
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      toggleSidebar();
    };
    view.addEventListener("keydown", onKeyDown, true);
    const unsubscribeMenu = window.desktopBridge?.onMenuAction((action) => {
      if (action === "sidebar.toggle" && useThreadPopoutStore.getState().workingKey === popoutKey) {
        toggleSidebar();
      }
    });
    return () => {
      view.removeEventListener("keydown", onKeyDown, true);
      unsubscribeMenu?.();
    };
  }, [keybindings, popoutKey, readPanelsOpen, toggleSidebar, view]);

  return (
    <div
      className={
        mobileSidebarSheetMounted
          ? "hidden"
          : "pointer-events-none fixed top-[var(--workspace-controls-top)] left-[var(--workspace-controls-left)] z-50 flex h-[var(--workspace-topbar-height)] items-center"
      }
      data-sidebar-control=""
    >
      <SharedTooltipTrigger
        render={
          <SidebarTrigger
            variant="ghost"
            className="pointer-events-auto"
            aria-label={gt`Toggle group sidebar`}
          />
        }
        label={
          shortcutLabel
            ? gt`Toggle group sidebar (${{ shortcut: shortcutLabel }})`
            : gt`Toggle group sidebar`
        }
        side="bottom"
      />
    </div>
  );
}

function GroupPopoutContent({ popout }: { readonly popout: GroupThreadPopout }) {
  const {
    key: popoutKey,
    groups: ownedGroups,
    activeTarget,
    groupByGroups,
    isFullscreen,
    ChatView,
    GroupPopoutSidebar,
  } = popout;
  const gt = useGT();
  const returnToMainWindow = useReturnToMainWindow();
  const allShells = useQuietThreadShells();
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const allReachableShellsLive = useAtomValue(allReachableShellsLiveAtom);
  const allEnabledShellsLive = useAtomValue(allEnabledShellsLiveAtom);
  const delegatedUnderParent = useDelegatedUnderParent();
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const popouts = useThreadPopoutStore((state) => state.popouts);
  const snoozedPopouts = useThreadPopoutStore((state) => state.snoozedPopouts);
  const handleNewThread = useNewThreadHandler();
  const { scratchEnvironmentId, scratchWorkspaceRootFor, startScratchThread } = useScratchProject();
  const startNewThreadPreset = useStartNewThreadPreset();
  const interfaceFontSize = useClientSettings((settings) => settings.fontSizeInterface);
  const panelAnimations = usePanelAnimationSettings();
  const composerRef = useRef<ChatComposerHandle | null>(null);

  const ownedGroupIds = ownedGroups.map((entry) => entry.id);
  const ownedGroupIdSet = new Set(ownedGroupIds);
  const visibleThreads = filterVisibleThreadListThreads(allShells, { delegatedUnderParent });
  const visibleGroupThreads = visibleThreads.filter(
    (thread) =>
      thread.deletedAt == null &&
      !hiddenKeys.has(threadKey(scopeThreadRef(thread.environmentId, thread.id))),
  );
  const members = visibleGroupThreads.filter(
    (thread) => thread.group != null && ownedGroupIdSet.has(thread.group.id),
  );
  const groupDraftIds = useComposerDraftStore(
    useShallow((store) => selectGroupPopoutDraftIds(store.draftThreadsByThreadKey, ownedGroupIds)),
  );
  // Includes promoting drafts so a window never closes while its last draft is mid-send.
  const hasAnyOwnedDraft = useComposerDraftStore((store) =>
    Object.values(store.draftThreadsByThreadKey).some(
      (session) => session.group != null && ownedGroupIdSet.has(session.group.id),
    ),
  );
  const firstDraftId = groupDraftIds[0] ?? null;
  const firstDraftSession = useComposerDraftStore((store) =>
    firstDraftId ? (store.draftThreadsByThreadKey[firstDraftId] ?? null) : null,
  );
  const firstGroupDraft =
    firstDraftId !== null && firstDraftSession !== null
      ? (() => {
          const ref = scopeThreadRef(firstDraftSession.environmentId, firstDraftSession.threadId);
          return hiddenKeys.has(threadKey(ref)) ? null : { draftId: firstDraftId, threadRef: ref };
        })()
      : null;

  const liveGroups: ReadonlyArray<ThreadGroup> = ownedGroups.map((entry) => {
    const groupMembers = members.filter((member) => member.group?.id === entry.id);
    return (
      groupMembers.find((member) => member.group?.icon)?.group ??
      groupMembers[0]?.group ??
      (firstDraftSession?.group?.id === entry.id ? firstDraftSession.group : null) ??
      entry
    );
  });

  const liveGroupById = new Map<string, ThreadGroup>();
  for (const thread of visibleGroupThreads) {
    const group = thread.group;
    if (!group) continue;
    const existing = liveGroupById.get(group.id);
    if (!existing || (!existing.icon && group.icon)) {
      liveGroupById.set(group.id, group);
    }
  }
  const sourceWindowLabelByGroupId = new Map<string, string>();
  for (const entry of [...popouts, ...snoozedPopouts]) {
    if (entry.kind === "group" && entry.key !== popoutKey) {
      const label = formatGroupPopoutLabel(
        entry.groups.map((group) => liveGroupById.get(group.id) ?? group),
      );
      for (const group of entry.groups) sourceWindowLabelByGroupId.set(group.id, label);
    }
  }
  const availableById = new Map<
    string,
    { group: ThreadGroup; memberCount: number; latestActivityAt: string }
  >();
  for (const thread of visibleGroupThreads) {
    const group = thread.group;
    if (!group || ownedGroupIdSet.has(group.id)) continue;
    const existing = availableById.get(group.id);
    const activityAt = thread.updatedAt ?? "";
    if (!existing) {
      availableById.set(group.id, { group, memberCount: 1, latestActivityAt: activityAt });
    } else {
      existing.memberCount += 1;
      if (!existing.group.icon && group.icon) existing.group = group;
      if (activityAt > existing.latestActivityAt) existing.latestActivityAt = activityAt;
    }
  }
  const availableGroups = [...availableById.values()]
    .toSorted((left, right) => right.latestActivityAt.localeCompare(left.latestActivityAt))
    .map(({ group, memberCount }) => ({
      group,
      memberCount,
      sourceWindowLabel: sourceWindowLabelByGroupId.get(group.id) ?? null,
    }));

  const activeDraftId = activeTarget?.kind === "draft" ? activeTarget.draftId : null;
  const draftSession = useComposerDraftStore((store) =>
    activeDraftId === null ? null : store.getDraftSession(activeDraftId),
  );
  const draftRedirect = useComposerDraftStore((store) =>
    activeDraftId === null ? null : store.getPromotedDraftRedirect(activeDraftId),
  );
  const hidingAnywhere = useAnyEnvironmentHiding();
  const draftRedirectShell = useQuietThreadShell(draftRedirect ?? null);
  const serverThreadRef = activeTarget?.kind === "server" ? activeTarget.threadRef : null;
  const serverThreadShell = useQuietThreadShell(serverThreadRef);
  const serverThreadDraftId = useComposerDraftStore((store) =>
    serverThreadRef ? store.getDraftIdByRef(serverThreadRef) : null,
  );
  const liveDraftThreadRef =
    draftSession !== null
      ? (draftSession.promotedTo ??
        scopeThreadRef(draftSession.environmentId, draftSession.threadId))
      : draftRedirect;
  const canonicalActiveThreadRef =
    activeTarget?.kind === "draft"
      ? (liveDraftThreadRef ?? activeTarget.threadRef)
      : serverThreadRef;
  const singlePopoutForActive = useSingleThreadPopout(canonicalActiveThreadRef);
  const shellStatus = useEnvironmentShellStatus(
    serverThreadRef?.environmentId ?? members[0]?.environmentId ?? null,
  );
  const bootstrapComplete = isThreadRouteSnapshotAuthoritative(shellStatus);

  // Older settled members load on demand; retain the active thread's family independently of the main sidebar.
  useGroupOpenThreadFamily(serverThreadRef, bootstrapComplete && serverThreadShell === null);
  const unlistedDetail = useEnvironmentThread(
    serverThreadRef !== null && serverThreadShell === null ? serverThreadRef.environmentId : null,
    serverThreadRef !== null && serverThreadShell === null ? serverThreadRef.threadId : null,
  );
  const unlistedThread = Option.getOrNull(Option.map(unlistedDetail.data, (p) => p.thread));
  const serverOwnerGroup = useThreadOwnerGroup(serverThreadRef);
  const unlistedParentRef =
    serverThreadRef !== null &&
    serverThreadShell === null &&
    unlistedThread !== null &&
    !isListedThreadLineage(unlistedThread.lineage) &&
    unlistedThread.lineage.parentThreadId !== null
      ? scopeThreadRef(serverThreadRef.environmentId, unlistedThread.lineage.parentThreadId)
      : null;
  const unlistedParentOwnerGroup = useThreadOwnerGroup(unlistedParentRef);
  const resolvedServerOwnerGroup =
    serverOwnerGroup ?? unlistedThread?.group ?? unlistedParentOwnerGroup;
  const activeRowThreadKey =
    serverThreadRef === null
      ? null
      : scopedThreadKey(
          resolveListedAncestorThreadRef(unlistedParentRef ?? serverThreadRef, allShells),
        );

  // Preserve ChatView instance across draft -> server promotion, mirroring ThreadRouteView.
  const [handoffKey, setHandoffKey] = useState<{ threadKey: string; key: string } | null>(null);
  const nextHandoffKey =
    activeDraftId !== null && draftSession === null && draftRedirect
      ? handoffKey?.key === activeDraftId
        ? handoffKey
        : { threadKey: scopedThreadKey(draftRedirect), key: activeDraftId }
      : serverThreadRef && handoffKey?.threadKey === scopedThreadKey(serverThreadRef)
        ? handoffKey
        : serverThreadRef && serverThreadDraftId
          ? { threadKey: scopedThreadKey(serverThreadRef), key: serverThreadDraftId }
          : null;
  if (nextHandoffKey !== handoffKey) {
    setHandoffKey(nextHandoffKey);
  }

  const serverRenderState =
    serverThreadRef === null
      ? null
      : resolveThreadRouteRenderState({
          bootstrapComplete,
          serverThreadExists: serverThreadShell !== null,
          serverThreadDeleted: serverThreadShell?.deletedAt != null,
          unlistedThreadDetail: unlistedDetail,
          draftThreadExists: serverThreadDraftId !== null,
        });
  const serverEnvironmentUnreachable = useAtomValue(
    environmentUnreachableAtom(serverThreadRef?.environmentId ?? null),
  );
  const activeServerGone =
    serverThreadRef !== null &&
    (serverEnvironmentUnreachable ||
      hiddenKeys.has(threadKey(serverThreadRef)) ||
      serverRenderState === "missing" ||
      (serverThreadShell !== null &&
        (serverThreadShell.archivedAt !== null ||
          serverThreadShell.deletedAt != null ||
          !ownedGroupIdSet.has(resolvedServerOwnerGroup?.id ?? ""))) ||
      (unlistedThread !== null && !ownedGroupIdSet.has(resolvedServerOwnerGroup?.id ?? "")));
  const activeDraftHidden =
    draftSession !== null &&
    (hiddenKeys.has(threadKey(scopeThreadRef(draftSession.environmentId, draftSession.threadId))) ||
      (draftSession.promotedTo != null && hiddenKeys.has(threadKey(draftSession.promotedTo))));
  const activeDraftLeftGroup =
    draftSession !== null && !ownedGroupIdSet.has(draftSession.group?.id ?? "");
  const draftRedirectHidden = draftRedirect !== null && hiddenKeys.has(threadKey(draftRedirect));
  const draftRedirectBlocked =
    draftRedirect !== null &&
    (draftRedirectHidden || (hidingAnywhere && draftRedirectShell === null));
  const draftRefChanged =
    activeTarget?.kind === "draft" &&
    draftSession !== null &&
    liveDraftThreadRef !== null &&
    (liveDraftThreadRef.environmentId !== activeTarget.threadRef.environmentId ||
      liveDraftThreadRef.threadId !== activeTarget.threadRef.threadId);
  const fallbackTarget = pickGroupFallbackTarget(members, firstGroupDraft);

  const needsReconcile =
    activeTarget === null
      ? fallbackTarget !== null ||
        ((bootstrapComplete || allReachableShellsLive) && members.length === 0 && !hasAnyOwnedDraft)
      : activeTarget.kind === "draft"
        ? draftSession === null || activeDraftHidden || activeDraftLeftGroup || draftRefChanged
        : activeServerGone;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows draft promotion/environment changes, switches away from threads that leave or hide from the owned groups, and closes the native window if all groups empty
  useEffect(() => {
    if (!needsReconcile) return;
    if (
      activeTarget?.kind === "draft" &&
      draftSession !== null &&
      !activeDraftHidden &&
      !activeDraftLeftGroup &&
      draftRefChanged &&
      liveDraftThreadRef !== null
    ) {
      setGroupPopoutTarget(
        popoutKey,
        {
          kind: "draft",
          draftId: activeTarget.draftId,
          threadRef: liveDraftThreadRef,
        },
        { replace: true },
      );
      return;
    }
    if (
      activeTarget?.kind === "draft" &&
      draftSession === null &&
      draftRedirect !== null &&
      !draftRedirectHidden
    ) {
      setGroupPopoutTarget(
        popoutKey,
        { kind: "server", threadRef: draftRedirect },
        { replace: true },
      );
      return;
    }
    if (fallbackTarget !== null) {
      setGroupPopoutTarget(popoutKey, fallbackTarget);
      return;
    }
    if (hasAnyOwnedDraft) {
      setGroupPopoutTarget(popoutKey, null);
      return;
    }
    closeGroupPopoutWindow(popoutKey);
  }, [
    activeDraftHidden,
    activeDraftLeftGroup,
    activeTarget,
    draftRedirect,
    draftRedirectHidden,
    draftRefChanged,
    draftSession,
    fallbackTarget,
    hasAnyOwnedDraft,
    liveDraftThreadRef,
    needsReconcile,
    popoutKey,
  ]);

  const emptySubGroupIds =
    allEnabledShellsLive && ownedGroups.length > 1
      ? ownedGroups
          .filter((entry) => {
            if (members.some((member) => member.group?.id === entry.id)) return false;
            if (unlistedThread?.group?.id === entry.id) return false;
            const drafts = useComposerDraftStore.getState().draftThreadsByThreadKey;
            return !Object.values(drafts).some((session) => session.group?.id === entry.id);
          })
          .map((entry) => entry.id)
      : [];
  const firstEmptySubGroupId =
    emptySubGroupIds.length > 0 && emptySubGroupIds.length < ownedGroups.length
      ? emptySubGroupIds[0]!
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prunes individual stale sub-groups from a multi-group window once all enabled environments report live shells
  useEffect(() => {
    if (firstEmptySubGroupId !== null) {
      removeGroupFromPopout(popoutKey, firstEmptySubGroupId);
    }
  }, [firstEmptySubGroupId, popoutKey]);

  const startNewThreadInGroup = useStableCallback((mode: "project" | "scratch") => {
    if (liveGroups.length === 0) return false;
    if (liveGroups.length > 1) {
      openCommandPalette({ open: "new-thread-in-group", popoutKey, newThreadMode: mode });
      return true;
    }
    const targetGroup = liveGroups[0]!;
    if (mode === "scratch") {
      const envId = resolveGroupScratchEnvironmentId({
        groupId: targetGroup.id,
        activeEnvironmentId: canonicalActiveThreadRef?.environmentId ?? null,
        members,
        connectedEnvironmentIds,
        scratchWorkspaceRootFor,
        preferredEnvironmentId: scratchEnvironmentId(
          canonicalActiveThreadRef?.environmentId ?? null,
        ),
      });
      if (envId === null) return false;
      void startScratchThread(envId, { group: targetGroup });
      return true;
    }
    const projectRef = resolveGroupNewThreadProjectRef({
      groupId: targetGroup.id,
      activeThread: serverThreadShell,
      activeDraft: draftSession,
      members,
      connectedEnvironmentIds,
    });
    if (projectRef !== null) {
      void handleNewThread(projectRef, { group: targetGroup });
      return true;
    }
    openCommandPalette({ open: "new-thread-in" });
    return true;
  });

  const startNewThreadPresetInGroup = useStableCallback((presetId: string) => {
    if (liveGroups.length === 0) return false;
    const preset = appAtomRegistry
      .get(newThreadPresetsAtom)
      .find((candidate) => candidate.id === presetId);
    if (!preset) return false;
    if (liveGroups.length > 1) {
      openCommandPalette({
        open: "new-thread-in-group",
        popoutKey,
        newThreadMode: "preset",
        presetId: preset.id,
      });
      return true;
    }
    void startNewThreadPreset(preset, { group: liveGroups[0]! });
    return true;
  });

  const readPopoutContext = useStableCallback(() => ({
    ...readGroupPanelsOpen(canonicalActiveThreadRef),
    draftThreadRoute: activeTarget?.kind === "draft",
  }));
  const readPopoutEnvironmentId = useStableCallback(
    () => canonicalActiveThreadRef?.environmentId ?? null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the group pop-out window's key scopes and area focus, and stops them when it closes
  useEffect(
    () =>
      startPopoutWindow(popout.window, {
        onNewThreadInGroup: startNewThreadInGroup,
        onNewThreadPresetInGroup: startNewThreadPresetInGroup,
        readContext: readPopoutContext,
        readEnvironmentId: readPopoutEnvironmentId,
      }),
    [
      popout.window,
      readPopoutContext,
      readPopoutEnvironmentId,
      startNewThreadInGroup,
      startNewThreadPresetInGroup,
    ],
  );

  const isMacosDesktop = isElectron && isMacPlatform(navigator.platform);
  const viewportWidth = useSyncExternalStore(
    (onChange) => {
      popout.window.addEventListener("resize", onChange);
      return () => popout.window.removeEventListener("resize", onChange);
    },
    () => popout.window.innerWidth,
  );
  const [sidebarWidth, setSidebarWidth] = useState(readInitialSidebarWidth);
  const sidebarMinimumWidth = resolveThreadSidebarMinimumWidth(
    GROUP_SIDEBAR_MIN_BRAND_WIDTH,
    interfaceFontSize,
  );
  const sidebarMaximumWidth = resolveThreadSidebarMaximumWidth(viewportWidth, sidebarMinimumWidth);
  const resetSidebarWidth = () => {
    try {
      removeLocalStorageItem(THREAD_SIDEBAR_WIDTH_STORAGE_KEY);
    } catch {
      // ignore storage failure
    }
    setSidebarWidth(resolveInitialThreadSidebarWidth(null));
  };

  const windowControlsInsetStyle = (
    isMacosDesktop && !isFullscreen
      ? { "--workspace-controls-left": MACOS_TRAFFIC_LIGHTS_LEFT_INSET }
      : {}
  ) as CSSProperties;
  const sidebarProviderStyle = {
    "--sidebar-width": `${clampThreadSidebarWidth(sidebarWidth, sidebarMinimumWidth, sidebarMaximumWidth)}px`,
    "--panel-animation-duration": `${panelAnimations.durationMs}ms`,
    ...windowControlsInsetStyle,
  } as CSSProperties;
  const groupsLabel = formatGroupPopoutLabel(liveGroups);
  const sidebarArea = workspaceAreaProps("sidebar", 0, groupsLabel);

  const windowTitle =
    serverThreadShell?.title && serverThreadShell.title !== groupsLabel
      ? `${serverThreadShell.title} · ${groupsLabel}`
      : groupsLabel;

  let contentView: React.ReactNode = null;
  if (activeTarget?.kind === "draft") {
    if (singlePopoutForActive !== undefined && canonicalActiveThreadRef !== null) {
      contentView = <PoppedOutThreadState threadRef={canonicalActiveThreadRef} localToGroup />;
    } else if (draftSession && !activeDraftHidden && !activeDraftLeftGroup) {
      contentView = (
        <ChatView
          key={activeTarget.draftId}
          draftId={activeTarget.draftId}
          environmentId={draftSession.environmentId}
          threadId={draftSession.threadId}
          routeKind="draft"
          forceExpandedMobileComposer
        />
      );
    } else if (draftRedirect && !draftRedirectBlocked) {
      contentView = (
        <ChatView
          key={activeTarget.draftId}
          environmentId={draftRedirect.environmentId}
          threadId={draftRedirect.threadId}
          routeKind="server"
        />
      );
    }
  } else if (serverThreadRef) {
    if (singlePopoutForActive !== undefined) {
      contentView = <PoppedOutThreadState threadRef={serverThreadRef} localToGroup />;
    } else if (
      !activeServerGone &&
      (serverThreadShell !== null ||
        !bootstrapComplete ||
        (serverRenderState === "ready" && !hidingAnywhere))
    ) {
      contentView = (
        <ChatView
          key={nextHandoffKey?.key}
          environmentId={serverThreadRef.environmentId}
          threadId={serverThreadRef.threadId}
          routeKind="server"
        />
      );
    }
  }

  return (
    <div className="bg-background text-foreground">
      <title>{windowTitle}</title>
      <SidebarProvider
        className="h-dvh! min-h-0!"
        data-panel-animations={panelAnimations.active ? "true" : "false"}
        defaultOpen
        style={sidebarProviderStyle}
      >
        <Sidebar
          side="left"
          collapsible="offcanvas"
          data-group-popout-sidebar={popoutKey}
          {...sidebarArea}
          role="navigation"
          aria-label={groupsLabel}
          resizable={{
            collapseOnResize: true,
            maxWidth: sidebarMaximumWidth,
            minWidth: sidebarMinimumWidth,
            shouldAcceptWidth: ({ currentWidth, nextWidth, wrapper }) =>
              nextWidth <= currentWidth ||
              wrapper.clientWidth - nextWidth >= THREAD_MAIN_CONTENT_MIN_WIDTH,
            storageKey: THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
            onResize: setSidebarWidth,
          }}
          style={windowControlsInsetStyle}
        >
          <GroupPopoutSidebar
            popoutKey={popoutKey}
            groups={liveGroups}
            members={members}
            availableGroups={availableGroups}
            activeTarget={activeTarget}
            activeRowThreadKey={activeRowThreadKey}
            groupByGroups={groupByGroups}
            onToggleGroupByGroups={() => setGroupPopoutGrouped(popoutKey, !groupByGroups)}
            onSelectTarget={(target) => setGroupPopoutTarget(popoutKey, target)}
            onAddGroup={(group) => {
              addGroupToPopoutWindow(popoutKey, group);
            }}
            onRemoveGroup={(groupId) => returnGroupFromPopout(groupId)}
            onSnoozeWindow={(snoozedUntil) => snoozeGroupPopoutWindow(popoutKey, snoozedUntil)}
            onReturnToMainWindow={() => returnToMainWindow?.()}
          />
          <SidebarRail onDoubleClick={resetSidebarWidth} />
        </Sidebar>
        <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh">
          <ComposerHandleContext value={composerRef}>
            {contentView ?? (
              <Empty className="flex-1">
                <EmptyHeader>
                  <EmptyTitle>{gt`No thread selected`}</EmptyTitle>
                </EmptyHeader>
              </Empty>
            )}
          </ComposerHandleContext>
        </SidebarInset>
        <GroupPopoutSidebarControl
          popoutKey={popoutKey}
          view={popout.window}
          activeThreadRef={canonicalActiveThreadRef}
        />
      </SidebarProvider>
    </div>
  );
}

function GroupPopoutWindow({ popout }: { readonly popout: GroupThreadPopout }) {
  const router = useRouter();
  const [popoutRouter] = useState(() =>
    createPopoutRouter(router, { kind: "group", popoutKey: popout.key }),
  );

  return createPortal(
    <>
      <RouterContextProvider router={popoutRouter}>
        <OwnerWindowContext value={popout.window}>
          <PortalContainerContext value={popout.popups}>
            <ConfirmDialogHost />
            <SharedTooltipProvider>
              <GroupPopoutContent popout={popout} />
            </SharedTooltipProvider>
          </PortalContainerContext>
        </OwnerWindowContext>
      </RouterContextProvider>
      <QuitHoldOverlay />
    </>,
    popout.chat,
  );
}

const loadThreadPopoutChat = () => import("./threadPopoutChat");
const loadThreadPopoutGroup = () => import("./threadPopoutGroup");

/**
 * Mounted only while saved pop-out windows are waiting for their threads/groups to arrive after a
 * restart. Once every saved entry is restored or pruned, this component unmounts cleanly.
 */
function PopoutWindowRestorer() {
  const pendingRestore = useThreadPopoutStore((state) => state.pendingRestore);
  const allShells = useQuietThreadShells();
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const liveShellEnvironmentIds = useAtomValue(liveShellEnvironmentIdsAtom);
  const allEnabledShellsLive = useAtomValue(allEnabledShellsLiveAtom);
  const delegatedUnderParent = useDelegatedUnderParent();
  const draftThreadsByThreadKey = useComposerDraftStore((store) => store.draftThreadsByThreadKey);
  const attemptedRef = useRef<Set<PersistedPopoutWindow>>(new Set());
  const restoreChainRef = useRef<Promise<void>>(Promise.resolve());
  const unmountedRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels queued async window opens if ThreadPopoutHost unmounts
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores saved pop-out windows as their environments' thread shells arrive and prunes entries whose threads/groups no longer exist
  useEffect(() => {
    if (pendingRestore.length === 0) return;
    if (typeof window.desktopBridge?.allowThreadPopout !== "function") return;

    const visibleGroupThreads = filterVisibleThreadListThreads(allShells, {
      delegatedUnderParent,
    }).filter(
      (thread) =>
        thread.deletedAt == null &&
        thread.archivedAt === null &&
        !hiddenKeys.has(threadKey(scopeThreadRef(thread.environmentId, thread.id))),
    );
    const liveGroupById = new Map<string, ThreadGroup>();
    for (const thread of visibleGroupThreads) {
      const group = thread.group;
      if (!group) continue;
      const existing = liveGroupById.get(group.id);
      if (!existing || (!existing.icon && group.icon)) {
        liveGroupById.set(group.id, group);
      }
    }

    type RestoreTask =
      | { readonly kind: "prune"; readonly entry: PersistedPopoutWindow }
      | {
          readonly kind: "open-thread";
          readonly entry: PersistedPopoutWindow;
          readonly threadRef: ScopedThreadRef;
        }
      | {
          readonly kind: "open-group";
          readonly entry: PersistedPopoutWindow;
          readonly groups: ReadonlyArray<ThreadGroup>;
          readonly initialTarget: GroupPopoutTarget | null;
          readonly groupByGroups: boolean;
        };

    const tasks: RestoreTask[] = [];
    for (const entry of pendingRestore) {
      if (attemptedRef.current.has(entry)) continue;
      if (entry.kind === "thread") {
        const ref = scopeThreadRef(entry.environmentId, entry.threadId);
        const envUnreachable = appAtomRegistry.get(environmentUnreachableAtom(entry.environmentId));
        if (envUnreachable) {
          tasks.push({ kind: "prune", entry });
          continue;
        }
        const shell = readThreadShell(ref);
        if (shell !== null) {
          if (
            shell.archivedAt === null &&
            shell.deletedAt == null &&
            !hiddenKeys.has(threadKey(ref))
          ) {
            tasks.push({ kind: "open-thread", entry, threadRef: ref });
          } else {
            tasks.push({ kind: "prune", entry });
          }
        } else if (liveShellEnvironmentIds.has(entry.environmentId)) {
          // A live shell omits older settled threads; open the pop-out so SingleThreadPopoutWindow
          // resolves its detail endpoint and closes (pruning storage) only if genuinely deleted/archived.
          if (!hiddenKeys.has(threadKey(ref))) {
            tasks.push({ kind: "open-thread", entry, threadRef: ref });
          } else {
            tasks.push({ kind: "prune", entry });
          }
        }
        continue;
      }

      const groupIds = entry.groups.map((group) => group.id);
      const groupIdSet = new Set(groupIds);
      const members = visibleGroupThreads.filter(
        (thread) => thread.group != null && groupIdSet.has(thread.group.id),
      );
      const draftIds = selectGroupPopoutDraftIds(draftThreadsByThreadKey, groupIds);
      const savedActiveRef =
        entry.activeThread !== null
          ? scopeThreadRef(entry.activeThread.environmentId, entry.activeThread.threadId)
          : null;
      const savedActiveEnvUnreachable =
        entry.activeThread !== null
          ? appAtomRegistry.get(environmentUnreachableAtom(entry.activeThread.environmentId))
          : false;
      const savedActiveCanResolveDetail =
        savedActiveRef !== null &&
        !savedActiveEnvUnreachable &&
        !hiddenKeys.has(threadKey(savedActiveRef)) &&
        liveShellEnvironmentIds.has(savedActiveRef.environmentId);

      if (members.length === 0 && draftIds.length === 0) {
        if (savedActiveCanResolveDetail) {
          // The group may contain only older settled threads omitted from the live shell; open so
          // GroupPopoutContent fetches its family via useGroupOpenThreadFamily and closes if truly gone.
          tasks.push({
            kind: "open-group",
            entry,
            groups: entry.groups,
            initialTarget: { kind: "server", threadRef: savedActiveRef },
            groupByGroups: entry.groupByGroups,
          });
        } else if (allEnabledShellsLive || (savedActiveRef !== null && savedActiveEnvUnreachable)) {
          tasks.push({ kind: "prune", entry });
        }
        continue;
      }

      const activeGroupIds = new Set<string>();
      for (const member of members) {
        if (member.group) activeGroupIds.add(member.group.id);
      }
      for (const draftId of draftIds) {
        const session = draftThreadsByThreadKey[draftId];
        if (session?.group) activeGroupIds.add(session.group.id);
      }
      // Once every enabled environment is live, drop sub-groups that were emptied while closed
      // unless the saved active thread may still resolve an omitted older settled family in it.
      const restoredGroups = (
        allEnabledShellsLive && !savedActiveCanResolveDetail
          ? entry.groups.filter((group) => activeGroupIds.has(group.id))
          : entry.groups
      ).map((group) => liveGroupById.get(group.id) ?? group);
      if (restoredGroups.length === 0) {
        tasks.push({ kind: "prune", entry });
        continue;
      }
      const restoredGroupIdSet = new Set(restoredGroups.map((group) => group.id));
      const firstDraftId = draftIds[0] ?? null;
      const firstDraftSession = firstDraftId
        ? (draftThreadsByThreadKey[firstDraftId] ?? null)
        : null;
      const firstGroupDraft =
        firstDraftId !== null && firstDraftSession !== null
          ? (() => {
              const ref = scopeThreadRef(
                firstDraftSession.environmentId,
                firstDraftSession.threadId,
              );
              return hiddenKeys.has(threadKey(ref))
                ? null
                : { draftId: firstDraftId, threadRef: ref };
            })()
          : null;

      let initialTarget: GroupPopoutTarget | null = null;
      if (entry.activeDraftId) {
        const savedDraftId = entry.activeDraftId as DraftId;
        const draftStore = useComposerDraftStore.getState();
        const savedDraft = draftStore.getDraftSession(savedDraftId);
        if (savedDraft !== null && restoredGroupIdSet.has(savedDraft.group?.id ?? "")) {
          const ref =
            savedDraft.promotedTo ?? scopeThreadRef(savedDraft.environmentId, savedDraft.threadId);
          if (!hiddenKeys.has(threadKey(ref))) {
            initialTarget = { kind: "draft", draftId: savedDraftId, threadRef: ref };
          }
        } else {
          const redirect = draftStore.getPromotedDraftRedirect(savedDraftId);
          if (redirect !== null && !hiddenKeys.has(threadKey(redirect))) {
            const redirectShell = readThreadShell(redirect);
            if (
              redirectShell !== null &&
              redirectShell.archivedAt === null &&
              redirectShell.deletedAt == null &&
              restoredGroupIdSet.has(redirectShell.group?.id ?? "")
            ) {
              initialTarget = { kind: "server", threadRef: redirect };
            }
          }
        }
      }
      if (initialTarget === null && savedActiveRef !== null && !savedActiveEnvUnreachable) {
        const savedShell = readThreadShell(savedActiveRef);
        const savedOwnerGroup = readThreadOwnerGroup(savedActiveRef);
        const savedLiveInGroup =
          savedShell !== null &&
          savedShell.archivedAt === null &&
          savedShell.deletedAt == null &&
          !hiddenKeys.has(threadKey(savedActiveRef)) &&
          restoredGroupIdSet.has(savedOwnerGroup?.id ?? "");
        const savedOmittedOrPending =
          savedShell === null && !hiddenKeys.has(threadKey(savedActiveRef));
        if (savedLiveInGroup || savedOmittedOrPending) {
          initialTarget = { kind: "server", threadRef: savedActiveRef };
        }
      }
      if (initialTarget === null) {
        initialTarget = pickGroupFallbackTarget(members, firstGroupDraft);
      }
      tasks.push({
        kind: "open-group",
        entry,
        groups: restoredGroups,
        initialTarget,
        groupByGroups: entry.groupByGroups,
      });
    }

    if (tasks.length === 0) return;

    for (const task of tasks) {
      if (task.kind === "prune") {
        settlePendingPopoutRestore(task.entry);
        continue;
      }
      attemptedRef.current.add(task.entry);
      restoreChainRef.current = restoreChainRef.current.then(async () => {
        if (unmountedRef.current) return;
        try {
          const outcome =
            task.kind === "open-thread"
              ? await restoreThreadPopout(task.threadRef, loadThreadPopoutChat)
              : await restoreGroupsPopout(task.groups, task.initialTarget, loadThreadPopoutGroup, {
                  groupByGroups: task.groupByGroups,
                });
          if (unmountedRef.current) return;
          if (outcome === "opened" || outcome === "already-open") {
            settlePendingPopoutRestore(task.entry);
          }
        } catch {
          // Keep the saved entry for a future launch without retrying in a loop this session.
        }
      });
    }
  }, [
    allEnabledShellsLive,
    allShells,
    delegatedUnderParent,
    draftThreadsByThreadKey,
    hiddenKeys,
    liveShellEnvironmentIds,
    pendingRestore,
  ]);

  return null;
}

const MAX_SNOOZE_TIMEOUT_MS = 2_147_483_647;

/**
 * Mounted only while snoozed pop-out windows exist; prunes snoozed threads/groups that are
 * archived, deleted, hidden, or emptied while their window is closed, and automatically reopens
 * timed snoozed windows when their `snoozedUntil` deadline arrives.
 */
function SnoozedPopoutReconciler() {
  const snoozedPopouts = useThreadPopoutStore((state) => state.snoozedPopouts);
  const allShells = useQuietThreadShells();
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const liveShellEnvironmentIds = useAtomValue(liveShellEnvironmentIdsAtom);
  const allEnabledShellsLive = useAtomValue(allEnabledShellsLiveAtom);
  const delegatedUnderParent = useDelegatedUnderParent();
  const draftThreadsByThreadKey = useComposerDraftStore((store) => store.draftThreadsByThreadKey);
  const autoWakeAttemptedRef = useRef<Set<string>>(new Set());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- wakes timed snoozed pop-out windows when their scheduled wake time arrives (including after OS sleep)
  useEffect(() => {
    const activeTokens = new Set<string>();
    for (const entry of snoozedPopouts) {
      if (entry.snoozedUntil) activeTokens.add(`${entry.key}@${entry.snoozedUntil}`);
    }
    for (const token of autoWakeAttemptedRef.current) {
      if (!activeTokens.has(token)) autoWakeAttemptedRef.current.delete(token);
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    const checkDue = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      const nowMs = Date.now();
      let earliestWakeMs = Number.POSITIVE_INFINITY;
      for (const entry of useThreadPopoutStore.getState().snoozedPopouts) {
        if (!entry.snoozedUntil) continue;
        const wakeMs = Date.parse(entry.snoozedUntil);
        if (!Number.isFinite(wakeMs)) continue;
        const token = `${entry.key}@${entry.snoozedUntil}`;
        if (wakeMs <= nowMs) {
          if (autoWakeAttemptedRef.current.has(token)) continue;
          autoWakeAttemptedRef.current.add(token);
          if (entry.kind === "thread") {
            wakeSnoozedThreadPopout(entry.threadRef);
          } else {
            wakeSnoozedGroupPopout(entry.key);
          }
        } else if (wakeMs < earliestWakeMs) {
          earliestWakeMs = wakeMs;
        }
      }
      if (Number.isFinite(earliestWakeMs)) {
        const delay = Math.min(Math.max(100, earliestWakeMs - Date.now()), MAX_SNOOZE_TIMEOUT_MS);
        timer = setTimeout(checkDue, delay);
      }
    };

    checkDue();
    const onVisibility = () => {
      if (document.visibilityState === "visible") checkDue();
    };
    window.addEventListener("focus", checkDue);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      if (timer !== null) clearTimeout(timer);
      window.removeEventListener("focus", checkDue);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [snoozedPopouts]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prunes snoozed pop-out entries whose threads or groups are deleted, archived, hidden, or unreachable
  useEffect(() => {
    if (snoozedPopouts.length === 0) return;
    const visibleGroupThreads = filterVisibleThreadListThreads(allShells, {
      delegatedUnderParent,
    }).filter(
      (thread) =>
        thread.deletedAt == null &&
        thread.archivedAt === null &&
        !hiddenKeys.has(threadKey(scopeThreadRef(thread.environmentId, thread.id))),
    );

    for (const entry of snoozedPopouts) {
      if (entry.kind === "thread") {
        const ref = entry.threadRef;
        const envUnreachable = appAtomRegistry.get(environmentUnreachableAtom(ref.environmentId));
        const shell = readThreadShell(ref);
        if (
          envUnreachable ||
          hiddenKeys.has(threadKey(ref)) ||
          (shell !== null && (shell.archivedAt !== null || shell.deletedAt != null))
        ) {
          closeThreadPopout(ref);
        }
        continue;
      }

      const groupIds = entry.groups.map((group) => group.id);
      const groupIdSet = new Set(groupIds);
      const members = visibleGroupThreads.filter(
        (thread) => thread.group != null && groupIdSet.has(thread.group.id),
      );
      const draftIds = selectGroupPopoutDraftIds(draftThreadsByThreadKey, groupIds);
      const savedActiveRef = entry.activeTarget?.threadRef ?? null;
      const savedActiveEnvUnreachable =
        savedActiveRef !== null
          ? appAtomRegistry.get(environmentUnreachableAtom(savedActiveRef.environmentId))
          : false;
      const savedActiveCanResolveDetail =
        savedActiveRef !== null &&
        !savedActiveEnvUnreachable &&
        !hiddenKeys.has(threadKey(savedActiveRef)) &&
        liveShellEnvironmentIds.has(savedActiveRef.environmentId) &&
        readThreadShell(savedActiveRef) === null;

      if (members.length === 0 && draftIds.length === 0) {
        if (
          !savedActiveCanResolveDetail &&
          (allEnabledShellsLive || (savedActiveRef !== null && savedActiveEnvUnreachable))
        ) {
          closeGroupPopoutWindow(entry.key);
        }
        continue;
      }

      if (allEnabledShellsLive && !savedActiveCanResolveDetail && entry.groups.length > 1) {
        const activeGroupIds = new Set<string>();
        for (const member of members) {
          if (member.group) activeGroupIds.add(member.group.id);
        }
        for (const draftId of draftIds) {
          const session = draftThreadsByThreadKey[draftId];
          if (session?.group) activeGroupIds.add(session.group.id);
        }
        const emptyGroup = entry.groups.find((group) => !activeGroupIds.has(group.id));
        if (emptyGroup) {
          removeGroupFromPopout(entry.key, emptyGroup.id);
        }
      }
    }
  }, [
    allEnabledShellsLive,
    allShells,
    delegatedUnderParent,
    draftThreadsByThreadKey,
    hiddenKeys,
    liveShellEnvironmentIds,
    snoozedPopouts,
  ]);

  return null;
}

/** Draws each popped-out thread and thread group into its window. */
export function ThreadPopoutHost() {
  const popouts = useThreadPopoutStore((state) => state.popouts);
  const hasSnoozedPopouts = useThreadPopoutStore((state) => state.snoozedPopouts.length > 0);
  const hasPendingRestore = useThreadPopoutStore((state) => state.pendingRestore.length > 0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads saved desktop pop-out windows on mount and closes live windows on host unmount without clearing saved state
  useEffect(() => {
    if (typeof window.desktopBridge?.allowThreadPopout === "function") {
      hydratePendingPopoutRestores();
    }
    return closeAllThreadPopouts;
  }, []);
  return (
    <>
      {hasPendingRestore ? <PopoutWindowRestorer /> : null}
      {hasSnoozedPopouts ? <SnoozedPopoutReconciler /> : null}
      {popouts.map((popout) =>
        popout.kind === "group" ? (
          <GroupPopoutWindow key={popout.key} popout={popout} />
        ) : (
          <SingleThreadPopoutWindow key={popout.key} popout={popout} />
        ),
      )}
    </>
  );
}

/** What a window shows for a thread that is currently open or snoozed in another pop-out window. */
export function PoppedOutThreadState({
  threadRef,
  localToGroup = false,
  ownerGroup: ownerGroupOverride,
}: {
  readonly threadRef: ScopedThreadRef;
  /** Inside a group pop-out, bringing a standalone thread back returns it to the group window. */
  readonly localToGroup?: boolean;
  /** Optional resolved owner group (e.g. from an off-shell thread's loaded parent in ThreadRouteView). */
  readonly ownerGroup?: ThreadGroup | null | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const nowMinute = useNowMinute();
  const nowIso = `${nowMinute}:00.000Z`;
  const singlePopout = useSingleThreadPopout(threadRef);
  const activePopout = useThreadPopout(threadRef);
  const resolvedOwnerGroup = useThreadOwnerGroup(threadRef);
  const ownerGroup = ownerGroupOverride ?? resolvedOwnerGroup;
  const groupPopoutByGroupId = useGroupPopout(ownerGroup?.id ?? null);
  const inMainWindow = useOwnerWindow() === window;
  const panelHost = usePopoutPanelHost(threadRef);
  const groupPopout =
    singlePopout !== undefined
      ? undefined
      : activePopout?.kind === "group"
        ? activePopout
        : groupPopoutByGroupId;
  if (!localToGroup && groupPopout !== undefined) {
    const snoozed = isSnoozedPopout(groupPopout);
    const wakeLabel =
      snoozed && groupPopout.snoozedUntil
        ? snoozeWakeLabel(groupPopout.snoozedUntil, { now: nowIso }, messages)
        : null;
    const matchedGroup =
      ownerGroup ?? (groupPopout.groups.length === 1 ? groupPopout.groups[0]! : null);
    const groupName = ownerGroup?.name ?? formatGroupPopoutLabel(groupPopout.groups);
    return (
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyTitle>
            {snoozed ? (
              <T>
                This thread is in the snoozed <Var>{groupName}</Var> window
              </T>
            ) : (
              <T>
                This thread is open in the <Var>{groupName}</Var> window
              </T>
            )}
          </EmptyTitle>
          {wakeLabel ? (
            <EmptyDescription>{gt`Wakes ${{ when: wakeLabel }}`}</EmptyDescription>
          ) : null}
        </EmptyHeader>
        <EmptyContent className="flex-row justify-center">
          {inMainWindow ? (
            <Button
              size="sm"
              onClick={() =>
                matchedGroup
                  ? returnGroupFromPopout(matchedGroup.id)
                  : closeGroupPopoutWindow(groupPopout.key)
              }
            >
              <T>Return group here</T>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              if (panelHost !== null && revealThreadPopout(panelHost)) return;
              const target = { kind: "server", threadRef } as const;
              if (matchedGroup) revealOrWakeGroupPopout(matchedGroup.id, target, messages);
              else revealOrWakeGroupPopoutByKey(groupPopout.key, target, messages);
            }}
          >
            {snoozed ? <T>Open window</T> : <T>Show window</T>}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  if (singlePopout === undefined && panelHost !== null) {
    return (
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyTitle>
            <T>This thread is open in another window's side panel</T>
          </EmptyTitle>
        </EmptyHeader>
        <EmptyContent className="flex-row justify-center">
          <Button
            size="sm"
            onClick={() =>
              useRightPanelStore.getState().closeSurface(panelHost, `thread:${threadRef.threadId}`)
            }
          >
            <T>Bring back here</T>
          </Button>
          <Button size="sm" variant="outline" onClick={() => revealThreadPopout(panelHost)}>
            <T>Show window</T>
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  const singleSnoozed = singlePopout !== undefined && isSnoozedPopout(singlePopout);
  const singleWakeLabel =
    singlePopout !== undefined && isSnoozedPopout(singlePopout) && singlePopout.snoozedUntil
      ? snoozeWakeLabel(singlePopout.snoozedUntil, { now: nowIso }, messages)
      : null;
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          {singleSnoozed ? (
            <T>This thread's window is snoozed</T>
          ) : (
            <T>This thread is in its own window</T>
          )}
        </EmptyTitle>
        {singleWakeLabel ? (
          <EmptyDescription>{gt`Wakes ${{ when: singleWakeLabel }}`}</EmptyDescription>
        ) : null}
      </EmptyHeader>
      <EmptyContent className="flex-row justify-center">
        <Button
          size="sm"
          onClick={() => {
            if (localToGroup) {
              closeThreadPopout(threadRef);
            } else if (groupPopoutByGroupId !== undefined) {
              closeThreadPopout(threadRef);
              revealOrWakeGroupPopoutByKey(
                groupPopoutByGroupId.key,
                { kind: "server", threadRef },
                messages,
              );
            } else {
              releaseThreadForMainWindow(threadRef);
            }
          }}
        >
          {!localToGroup && groupPopoutByGroupId !== undefined ? (
            <T>Return to group window</T>
          ) : (
            <T>Bring back here</T>
          )}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => revealOrWakeThreadPopout(threadRef, messages)}
        >
          {singleSnoozed ? <T>Open window</T> : <T>Show window</T>}
        </Button>
      </EmptyContent>
    </Empty>
  );
}

/** What the main window shows for a group draft that is open or snoozed in its group's pop-out window. */
export function PoppedOutDraftState({ draftId }: { readonly draftId: DraftId }) {
  const gt = useGT();
  const messages = useMessages();
  const nowMinute = useNowMinute();
  const nowIso = `${nowMinute}:00.000Z`;
  const activeDraftPopout = useDraftPopout(draftId);
  const draftSession = useComposerDraftStore((store) => store.getDraftSession(draftId));
  const groupPopout = useGroupPopout(draftSession?.group?.id ?? null);
  const popout = activeDraftPopout ?? groupPopout;
  if (!popout) return null;
  const snoozed = isSnoozedPopout(popout);
  const wakeLabel =
    snoozed && popout.snoozedUntil
      ? snoozeWakeLabel(popout.snoozedUntil, { now: nowIso }, messages)
      : null;
  const matchedGroup =
    draftSession?.group ?? (popout.groups.length === 1 ? popout.groups[0]! : null);
  const groupName = draftSession?.group?.name ?? formatGroupPopoutLabel(popout.groups);
  const target: GroupPopoutTarget | undefined = draftSession
    ? {
        kind: "draft",
        draftId,
        threadRef:
          draftSession.promotedTo ??
          scopeThreadRef(draftSession.environmentId, draftSession.threadId),
      }
    : undefined;
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          {snoozed ? (
            <T>
              This draft is in the snoozed <Var>{groupName}</Var> window
            </T>
          ) : (
            <T>
              This draft is open in the <Var>{groupName}</Var> window
            </T>
          )}
        </EmptyTitle>
        {wakeLabel ? <EmptyDescription>{gt`Wakes ${{ when: wakeLabel }}`}</EmptyDescription> : null}
      </EmptyHeader>
      <EmptyContent className="flex-row justify-center">
        <Button
          size="sm"
          onClick={() =>
            matchedGroup
              ? returnGroupFromPopout(matchedGroup.id)
              : closeGroupPopoutWindow(popout.key)
          }
        >
          <T>Return group here</T>
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            matchedGroup
              ? revealOrWakeGroupPopout(matchedGroup.id, target, messages)
              : revealOrWakeGroupPopoutByKey(popout.key, target, messages)
          }
        >
          {snoozed ? <T>Open window</T> : <T>Show window</T>}
        </Button>
      </EmptyContent>
    </Empty>
  );
}
