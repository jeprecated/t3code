import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useParams } from "@tanstack/react-router";

import { useOwnerWindow } from "../lib/ownerWindow";
import { useThreadPopoutStore } from "../threadPopoutStore";
import { resolveThreadRouteTarget, type ThreadRouteTarget } from "../threadRoutes";

function useThreadRouteIds() {
  const environmentId = useParams({ strict: false, select: (params) => params.environmentId });
  const threadId = useParams({ strict: false, select: (params) => params.threadId });
  return { environmentId, threadId };
}

export function useThreadRouteTarget(): ThreadRouteTarget | null {
  const { environmentId, threadId } = useThreadRouteIds();
  const draftId = useParams({ strict: false, select: (params) => params.draftId });
  const ownerWindow = useOwnerWindow();
  const popout = useThreadPopoutStore((state) =>
    ownerWindow === window
      ? undefined
      : state.popouts.find((entry) => entry.window === ownerWindow),
  );
  if (popout !== undefined) {
    if (popout.kind === "thread") return { kind: "server", threadRef: popout.threadRef };
    return popout.activeTarget;
  }
  return resolveThreadRouteTarget({ environmentId, threadId, draftId });
}

export function useThreadRouteRef(): ScopedThreadRef | null {
  const target = useThreadRouteTarget();
  return target?.kind === "server" ? target.threadRef : null;
}
