import type { ScopedThreadRef } from "@t3tools/contracts/environment";

/** Snapshots the thread after `threadRef` in the list; the returned function navigates there. */
type PlanAdvanceToNextThread = (threadRef: ScopedThreadRef) => () => void;

const planners = new WeakMap<Window, PlanAdvanceToNextThread>();
let fallbackPlanner: PlanAdvanceToNextThread | null = null;

function resolveView(view: Window | undefined): Window | undefined {
  return view ?? (typeof globalThis.window === "undefined" ? undefined : globalThis.window);
}

export function registerAdvanceToNextThread(
  planner: PlanAdvanceToNextThread,
  view?: Window,
): () => void {
  const target = resolveView(view);
  if (target) {
    planners.set(target, planner);
    return () => {
      if (planners.get(target) === planner) planners.delete(target);
    };
  }
  fallbackPlanner = planner;
  return () => {
    if (fallbackPlanner === planner) fallbackPlanner = null;
  };
}

/** Null means no sidebar is mounted in `view` to supply the list order. */
export function planAdvanceToNextThread(
  threadRef: ScopedThreadRef,
  view?: Window,
): (() => void) | null {
  const target = resolveView(view);
  const planner = target ? planners.get(target) : fallbackPlanner;
  return planner?.(threadRef) ?? null;
}
