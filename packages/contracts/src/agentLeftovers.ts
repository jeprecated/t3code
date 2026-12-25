import * as Schema from "effect/Schema";

import { NonNegativeInt, PositiveInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** A process an agent started and left behind: no command of the agent still runs it. */
export const AgentLeftover = Schema.Struct({
  id: TrimmedNonEmptyString,
  /** The thread that started it: the subscribed one or a subagent of it. */
  threadId: ThreadId,
  label: TrimmedNonEmptyString,
  /** Memory and swap of the process and its children, coarsely rounded. */
  memoryBytes: NonNegativeInt,
  /** Server epoch milliseconds since when it has done nothing and served nobody. */
  quietSinceMs: NonNegativeInt,
  ports: Schema.Array(PositiveInt),
});
export type AgentLeftover = typeof AgentLeftover.Type;

export const AgentLeftoverList = Schema.Struct({ leftovers: Schema.Array(AgentLeftover) });
export type AgentLeftoverList = typeof AgentLeftoverList.Type;

/** How long Keep hides a leftover, and holds the agent session that would end it. */
export const AGENT_LEFTOVER_KEEP_HOURS = 4;

export const AgentLeftoversResolveInput = Schema.Struct({
  threadId: ThreadId,
  ids: Schema.Array(TrimmedNonEmptyString),
  action: Schema.Literals(["close", "keep"]),
});
export type AgentLeftoversResolveInput = typeof AgentLeftoversResolveInput.Type;

export class AgentLeftoversResolveError extends Schema.TaggedError<AgentLeftoversResolveError>()(
  "AgentLeftoversResolveError",
  { labels: Schema.Array(Schema.String) },
) {
  override get message() {
    return `Could not close ${this.labels.join(", ")}.`;
  }
}
