import type { ScopedThreadRef } from "@t3tools/contracts/environment";

type SettleAndAdvance = (threadRef: ScopedThreadRef) => void;

const settleHandlers = new WeakMap<Window, SettleAndAdvance>();
let fallbackSettleHandler: SettleAndAdvance | null = null;

function resolveView(view: Window | undefined): Window | undefined {
  return view ?? (typeof globalThis.window === "undefined" ? undefined : globalThis.window);
}

export function registerSettleAndAdvance(handler: SettleAndAdvance, view?: Window): () => void {
  const target = resolveView(view);
  if (target) {
    settleHandlers.set(target, handler);
    return () => {
      if (settleHandlers.get(target) === handler) settleHandlers.delete(target);
    };
  }
  fallbackSettleHandler = handler;
  return () => {
    if (fallbackSettleHandler === handler) fallbackSettleHandler = null;
  };
}

/** False means no sidebar is mounted in `view`; settle in place. */
export function settleAndAdvance(threadRef: ScopedThreadRef, view?: Window): boolean {
  const target = resolveView(view);
  const handler = target ? settleHandlers.get(target) : fallbackSettleHandler;
  if (!handler) return false;
  handler(threadRef);
  return true;
}

type SnoozeChoice = { readonly snoozedUntil: string };
type SnoozeAndAdvance = (threadRef: ScopedThreadRef, choice: SnoozeChoice) => void;

const snoozeHandlers = new WeakMap<Window, SnoozeAndAdvance>();
let fallbackSnoozeHandler: SnoozeAndAdvance | null = null;

export function registerSnoozeAndAdvance(handler: SnoozeAndAdvance, view?: Window): () => void {
  const target = resolveView(view);
  if (target) {
    snoozeHandlers.set(target, handler);
    return () => {
      if (snoozeHandlers.get(target) === handler) snoozeHandlers.delete(target);
    };
  }
  fallbackSnoozeHandler = handler;
  return () => {
    if (fallbackSnoozeHandler === handler) fallbackSnoozeHandler = null;
  };
}

/** False means no sidebar is mounted in `view`; snooze in place. */
export function snoozeAndAdvance(
  threadRef: ScopedThreadRef,
  choice: SnoozeChoice,
  view?: Window,
): boolean {
  const target = resolveView(view);
  const handler = target ? snoozeHandlers.get(target) : fallbackSnoozeHandler;
  if (!handler) return false;
  handler(threadRef, choice);
  return true;
}
