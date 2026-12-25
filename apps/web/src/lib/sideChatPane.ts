import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  resolveSideThreadOpenTarget,
  type SideThreadOpenIntent,
} from "@t3tools/client-runtime/side-thread";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { SideThreadOpenTarget } from "@t3tools/contracts/settings";

import type { ToolCallDiffTarget } from "../diffPanelStore";
import type { LinkedThreadTarget } from "@t3tools/client-runtime/linked-thread";
import type { useNavigate } from "@tanstack/react-router";

import { getClientSettings } from "../hooks/useSettings";
import { linkedThreadRouteParams } from "../linkedThreadSurface";
import { isElementOfAnyWindow } from "./ownerWindow";
import { rightPanelHostRef } from "../rightPanelHosts";
import {
  openPanelInPlace,
  selectActiveRightPanelSurface,
  useRightPanelStore,
} from "../rightPanelStore";
import {
  activePopoutThreadRef,
  isThreadPoppedOut,
  useThreadPopoutStore,
} from "../threadPopoutStore";

/** Whether an event started in the side chat pane (`data-side-chat-pane`), which the main chat ignores. */
export function isInSideChatPane(target: EventTarget | null): boolean {
  return isElementOfAnyWindow(target) && target.closest("[data-side-chat-pane]") !== null;
}

/**
 * Opens an embedded side thread's tool diffs in its parent's diff panel and runs its shell commands
 * in the parent's terminal drawer, since the embedded view hides its own. Other panel actions reach
 * the parent through `hostRightPanel`; diff selection and the drawer are not panel state.
 */
export interface SideChatParentPanel {
  /** The thread whose panel shows the embedded one. */
  readonly hostRef: ScopedThreadRef;
  readonly openToolDiff: (target: ToolCallDiffTarget) => void;
  readonly runShellCommand: (command: string) => void;
}

/**
 * Where opening `threadRef` should route. A side chat opens as a tab of its parent and returns the
 * parent, whose window shows the tab; any other thread returns `threadRef`. So does, for a click in
 * a pop-out (`fromPopout`), a side chat in its own window, which the pop-out's router raises.
 */
export function resolveThreadOpenRoute(
  threadRef: ScopedThreadRef,
  thread: Pick<OrchestrationV2ThreadShell, "lineage"> | null,
  fromPopout: boolean,
): ScopedThreadRef {
  const parentThreadId = thread?.lineage.sideChat === true ? thread.lineage.parentThreadId : null;
  if (parentThreadId === null || (fromPopout && isThreadPoppedOut(threadRef))) return threadRef;
  const parentRef = scopeThreadRef(threadRef.environmentId, parentThreadId);
  // The caller goes to the parent itself.
  openPanelInPlace(() => useRightPanelStore.getState().openThread(parentRef, threadRef.threadId));
  return parentRef;
}

/**
 * The popped-out thread whose open panel tab shows `threadRef`, or null. A thread has one editor,
 * so every other place that would draw it shows a placeholder.
 */
export function usePopoutPanelHost(threadRef: ScopedThreadRef | null): ScopedThreadRef | null {
  const popouts = useThreadPopoutStore((state) => state.popouts);
  return useRightPanelStore((state) => {
    if (threadRef === null) return null;
    for (const popout of popouts) {
      const hostRef = activePopoutThreadRef(popout);
      if (hostRef?.environmentId !== threadRef.environmentId) continue;
      const surface = selectActiveRightPanelSurface(state.byThreadKey, hostRef);
      if (surface?.kind === "thread" && surface.threadId === threadRef.threadId) return hostRef;
    }
    return null;
  });
}

/**
 * Whether `panelRef`'s right panel can show `threadRef` as a tab: a thread of the same environment
 * that is not the one the panel belongs to.
 */
function canOpenThreadInPanel(
  threadRef: ScopedThreadRef,
  panelRef: ScopedThreadRef | null,
): panelRef is ScopedThreadRef {
  if (panelRef === null) return false;
  const host = rightPanelHostRef(panelRef);
  return host.environmentId === threadRef.environmentId && host.threadId !== threadRef.threadId;
}

/**
 * Opens a side chat or subagent where the click asked: as a tab beside `panelRef`, the thread the
 * click happened in, or on the main screen through `navigate`. Returns where it went.
 */
export function openSideThread(input: {
  readonly threadRef: ScopedThreadRef;
  readonly panelRef: ScopedThreadRef | null;
  readonly intent: SideThreadOpenIntent;
  readonly navigate: (threadRef: ScopedThreadRef) => void;
}): SideThreadOpenTarget {
  const { threadRef, panelRef } = input;
  const target = resolveSideThreadOpenTarget({
    preference: getClientSettings().sideThreadOpenTarget,
    intent: input.intent,
    panelAvailable: canOpenThreadInPanel(threadRef, panelRef),
  });
  if (target === "panel" && panelRef !== null) {
    useRightPanelStore.getState().openThread(panelRef, threadRef.threadId);
  } else {
    input.navigate(threadRef);
  }
  return target;
}

/**
 * Opens the read-only view of a linked environment's thread where the click asked: as a tab in
 * `panelRef`'s right panel, or on the main screen, which is also where it goes without a panel.
 */
export function openLinkedThreadRead(input: {
  readonly panelRef: ScopedThreadRef | null;
  readonly target: LinkedThreadTarget;
  readonly intent: SideThreadOpenIntent;
  readonly navigate: ReturnType<typeof useNavigate>;
}) {
  const { panelRef, target } = input;
  const place = resolveSideThreadOpenTarget({
    preference: getClientSettings().sideThreadOpenTarget,
    intent: input.intent,
    panelAvailable: panelRef !== null,
  });
  if (place === "panel" && panelRef !== null) {
    useRightPanelStore.getState().openLinkedThread(panelRef, target);
    return;
  }
  void input.navigate({
    to: "/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
    params: linkedThreadRouteParams(target),
  });
}
