import { useSyncExternalStore } from "react";
import { isEditableFocused } from "./lib/editableFocus";

export interface ShortcutModifierState {
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const EMPTY_SHORTCUT_MODIFIER_STATE: ShortcutModifierState = {
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
};

function areShortcutModifierStatesEqual(
  left: ShortcutModifierState,
  right: ShortcutModifierState,
): boolean {
  return (
    left.metaKey === right.metaKey &&
    left.ctrlKey === right.ctrlKey &&
    left.altKey === right.altKey &&
    left.shiftKey === right.shiftKey
  );
}

function createShortcutModifierStore(ignoreEditable: boolean, view?: Window) {
  let state = EMPTY_SHORTCUT_MODIFIER_STATE;
  const listeners = new Set<() => void>();
  let stopTracking: (() => void) | null = null;
  const heldModifierCodes = new Map<string, keyof ShortcutModifierState>();

  const updateState = (next: ShortcutModifierState) => {
    if (areShortcutModifierStatesEqual(state, next)) return;
    state = next;
    for (const listener of listeners) listener();
  };
  // Dictation tools can omit Meta keyup after synthetic paste, leaving jump hints stuck.
  const onResetEvent = () => {
    heldModifierCodes.clear();
    updateState(EMPTY_SHORTCUT_MODIFIER_STATE);
  };
  const onKeyboardEvent = (event: KeyboardEvent) => {
    if (ignoreEditable && isEditableFocused(event.target)) return onResetEvent();
    const modifier = normalizeModifierKey(event.key);
    if (modifier && event.type === "keydown") heldModifierCodes.set(event.code, modifier);
    if (modifier && event.type === "keyup") heldModifierCodes.delete(event.code);
    const next = shortcutModifierStateAfterKeyboardEvent(state, event);
    // Chromium reports the flag as released while the other side is still down, so trust tracked keys.
    // A lost keyup is pruned below by the next event whose flags drop the modifier.
    const otherSideHeld = modifier !== null && [...heldModifierCodes.values()].includes(modifier);
    const nextState = otherSideHeld ? { ...next, [modifier]: true } : next;
    for (const [code, held] of heldModifierCodes) {
      if (!nextState[held]) heldModifierCodes.delete(code);
    }
    updateState(nextState);
  };
  const onFocus = (event: FocusEvent) => {
    if (ignoreEditable && isEditableFocused(event.target)) onResetEvent();
  };
  const startTracking = () => {
    const target = view ?? globalThis.window;
    if (!target) return () => {};
    target.addEventListener("focusin", onFocus);
    target.addEventListener("keydown", onKeyboardEvent, true);
    target.addEventListener("keyup", onKeyboardEvent, true);
    target.addEventListener("paste", onResetEvent, true);
    target.addEventListener("blur", onResetEvent);
    return () => {
      target.removeEventListener("focusin", onFocus);
      target.removeEventListener("keydown", onKeyboardEvent, true);
      target.removeEventListener("keyup", onKeyboardEvent, true);
      target.removeEventListener("paste", onResetEvent, true);
      target.removeEventListener("blur", onResetEvent);
      heldModifierCodes.clear();
      state = EMPTY_SHORTCUT_MODIFIER_STATE;
    };
  };

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      stopTracking ??= startTracking();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stopTracking?.();
        stopTracking = null;
      };
    },
    getSnapshot: () => state,
  };
}

export type ShortcutModifierStore = ReturnType<typeof createShortcutModifierStore>;

/** Shared by every subscriber; read it from a snapshot to re-render only when a derived value changes. */
export const shortcutModifierStore = createShortcutModifierStore(false);
const editableIgnoringShortcutModifierStore = createShortcutModifierStore(true);
const modifierStoreByWindow = new WeakMap<Window, ShortcutModifierStore>();

/** Modifier store scoped to a pop-out window (or the main window's shared store). */
export function shortcutModifierStoreFor(view: Window = window): ShortcutModifierStore {
  if (view === window) return shortcutModifierStore;
  let store = modifierStoreByWindow.get(view);
  if (store === undefined) {
    store = createShortcutModifierStore(false, view);
    modifierStoreByWindow.set(view, store);
  }
  return store;
}

export function useShortcutModifierState(ignoreEditable = false): ShortcutModifierState {
  const store = ignoreEditable ? editableIgnoringShortcutModifierStore : shortcutModifierStore;
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

function normalizeModifierKey(key: string): keyof ShortcutModifierState | null {
  switch (key) {
    case "Meta":
    case "OS":
    case "Command":
      return "metaKey";
    case "Control":
      return "ctrlKey";
    case "Alt":
    case "Option":
      return "altKey";
    case "Shift":
      return "shiftKey";
    default:
      return null;
  }
}

export function shortcutModifierStateAfterKeyboardEvent(
  currentState: ShortcutModifierState,
  event: KeyboardEvent,
): ShortcutModifierState {
  const normalizedModifierKey = normalizeModifierKey(event.key);
  let nextState: ShortcutModifierState;
  if (normalizedModifierKey) {
    nextState = {
      ...currentState,
      [normalizedModifierKey]: event.type === "keydown",
    };
  } else {
    // Dictation paste can poison real events with metaKey=true until a physical Meta press.
    nextState = {
      metaKey: currentState.metaKey && event.metaKey,
      ctrlKey: currentState.ctrlKey && event.ctrlKey,
      altKey: currentState.altKey && event.altKey,
      shiftKey: currentState.shiftKey && event.shiftKey,
    };
  }

  return areShortcutModifierStatesEqual(currentState, nextState) ? currentState : nextState;
}
