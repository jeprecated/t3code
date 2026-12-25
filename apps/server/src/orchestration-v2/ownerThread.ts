import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import type * as ProjectionStore from "./ProjectionStore.ts";

/** The thread a person sees this one in: a subagent lives inside its parent's view. */
export const readOwnerThread = Effect.fnUntraced(function* (
  projections: Pick<ProjectionStore.ProjectionStoreV2["Service"], "getThreadShell">,
  threadId: ThreadId,
) {
  let owner = yield* projections.getThreadShell(threadId);
  const seen = new Set<ThreadId>();
  while (
    owner !== null &&
    owner.lineage.relationshipToParent === "subagent" &&
    owner.lineage.parentThreadId !== null &&
    !seen.has(owner.id)
  ) {
    seen.add(owner.id);
    const parent = yield* projections.getThreadShell(owner.lineage.parentThreadId);
    if (parent === null) break;
    owner = parent;
  }
  return owner;
});
