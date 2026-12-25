import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { create } from "zustand";

import {
  type CommandPaletteUiAction,
  type CommandPaletteUiState,
  reduceCommandPaletteUiState,
} from "./components/CommandPalette.logic";
import { isHtmlElementOfAnyWindow, useOwnerWindow } from "./lib/ownerWindow";
import { getWorkspaceFocusRequestVersion } from "./lib/workspaceFocus";
import { activePopoutTargetKeyForWindow, workingThreadPopoutWindow } from "./threadPopoutStore";

const INITIAL_STATE: CommandPaletteUiState = {
  open: false,
  mode: "command",
  openIntent: null,
  session: 0,
};

export const useCommandPaletteStore = create<CommandPaletteUiState>(() => INITIAL_STATE);

let returnFocus: {
  element: HTMLElement | null;
  href: string;
  popoutTargetKey: string | null;
  ownerWindow: Window;
  focusRequest: number;
} | null = null;

let paletteOwnerWindow: Window =
  typeof window !== "undefined" ? window : (undefined as unknown as Window);
const paletteOwnerWindowListeners = new Set<() => void>();
function setPaletteOwnerWindow(next: Window): void {
  if (paletteOwnerWindow === next) return;
  paletteOwnerWindow = next;
  for (const listener of paletteOwnerWindowListeners) listener();
}

/** The native `Window` that currently owns the open Command Palette session. */
export function useCommandPaletteOwnerWindow(): Window {
  return useSyncExternalStore(
    (listener) => {
      paletteOwnerWindowListeners.add(listener);
      return () => paletteOwnerWindowListeners.delete(listener);
    },
    () => paletteOwnerWindow,
    () => window,
  );
}

export function dispatchCommandPalette(action: CommandPaletteUiAction): void {
  const state = useCommandPaletteStore.getState();
  const next = reduceCommandPaletteUiState(state, action);
  const openingOrSwitchingWindow = next.open && (!state.open || next.session !== state.session);
  if (openingOrSwitchingWindow) {
    const ownerWindow = workingThreadPopoutWindow() ?? window;
    setPaletteOwnerWindow(ownerWindow);
    const activeEl = ownerWindow.document.activeElement;
    // The workspace turns inert before the popup mounts, which blurs the opener.
    if (!state.open || returnFocus?.ownerWindow !== ownerWindow) {
      returnFocus = {
        element: isHtmlElementOfAnyWindow(activeEl) ? activeEl : null,
        href: ownerWindow === window ? window.location.href : "",
        popoutTargetKey:
          ownerWindow === window ? null : activePopoutTargetKeyForWindow(ownerWindow),
        ownerWindow,
        focusRequest: getWorkspaceFocusRequestVersion(),
      };
    }
  }
  useCommandPaletteStore.setState(next, true);
}

/**
 * Where the closing palette should return focus: `false` when a command navigated or asked
 * for workspace focus (the destination owns it), else the opener, or `true` for the default.
 */
export function getCommandPaletteReturnFocus(view: Window = window): HTMLElement | boolean {
  if (!returnFocus || returnFocus.ownerWindow !== view) return false;
  if (getWorkspaceFocusRequestVersion() !== returnFocus.focusRequest) return false;
  if (view === window) {
    if (window.location.href !== returnFocus.href) return false;
  } else if (activePopoutTargetKeyForWindow(view) !== returnFocus.popoutTargetKey) {
    return false;
  }
  const { element } = returnFocus;
  return element?.isConnected && !element.matches(":disabled") ? element : true;
}

/** The element the palette opened from, while focus is still inside the palette. */
export function getCommandPaletteOpener(): HTMLElement | null {
  if (!returnFocus) return null;
  const active = returnFocus.ownerWindow.document.activeElement;
  if (!active?.closest("[data-command-palette]")) return null;
  return returnFocus.element;
}

const mountedPopupsByWindow = new Map<Window, number>();

/** True while the palette popup is on screen in `view` (defaults to the main window). */
export function isCommandPalettePopupMounted(view?: Window): boolean {
  const target = view ?? window;
  return (mountedPopupsByWindow.get(target) ?? 0) > 0;
}

/** Called from inside the popup, so it counts exactly while the popup element is in its window's DOM. */
export function useCommandPalettePopupMount(): void {
  const ownerWindow = useOwnerWindow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Every keydown listener asks whether the popup is on screen in its window; a per-window counter kept at commit time spares them a document query per keystroke.
  useLayoutEffect(() => {
    mountedPopupsByWindow.set(ownerWindow, (mountedPopupsByWindow.get(ownerWindow) ?? 0) + 1);
    return () => {
      const next = (mountedPopupsByWindow.get(ownerWindow) ?? 1) - 1;
      if (next <= 0) mountedPopupsByWindow.delete(ownerWindow);
      else mountedPopupsByWindow.set(ownerWindow, next);
    };
  }, [ownerWindow]);
}

// The palette is only mounted on app-shell routes (not /pair, sign-in or
// landings), so its shortcuts must stay inert elsewhere.
let mountedPalettes = 0;

export function isCommandPaletteMounted(): boolean {
  return mountedPalettes > 0;
}

/**
 * Marks the palette as mounted while the calling component is. An unmounted
 * palette cannot stay open, so the last unmount resets the store.
 */
export function useCommandPaletteMount(): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The palette's mount gates its global shortcuts, and leaving the route while it is open calls no close handler, so only unmount can reset the store.
  useEffect(() => {
    mountedPalettes += 1;
    return () => {
      mountedPalettes -= 1;
      if (mountedPalettes === 0) {
        useCommandPaletteStore.setState(
          (state) => ({ ...INITIAL_STATE, session: state.session + 1 }),
          true,
        );
      }
    };
  }, []);
}
