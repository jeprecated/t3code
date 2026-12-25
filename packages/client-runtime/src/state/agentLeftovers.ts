import { AGENT_LEFTOVER_KEEP_HOURS, type AgentLeftover } from "@t3tools/contracts/agentLeftovers";
import { mSource, msg, plural, part } from "gt-i18n";
import type { M } from "gt-i18n";

export interface AgentLeftoversPresentation {
  readonly ids: ReadonlyArray<string>;
  readonly title: string;
  /** The names a title for several leaves out; null for one. */
  readonly names: string | null;
  readonly memoryBytes: number;
  /** When the last of them went idle. */
  readonly quietSinceMs: number;
  readonly keepLabel: string;
}

/** What a thread's agent left running, as one line with one decision. */
export function presentAgentLeftovers(
  leftovers: ReadonlyArray<AgentLeftover>,
  resolve: M = mSource,
): AgentLeftoversPresentation | null {
  const [only] = leftovers;
  if (only === undefined) return null;
  const count = leftovers.length;
  return {
    ids: leftovers.map((leftover) => leftover.id),
    title:
      count === 1
        ? resolve(msg`Left running · ${{ label: only.label }}`)
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`Left running · ${{ count }} process`,
                other: part`Left running · ${{ count }} processes`,
              },
            )}`,
          ),
    names:
      count === 1 ? null : [...new Set(leftovers.map((leftover) => leftover.label))].join(", "),
    memoryBytes: leftovers.reduce((total, leftover) => total + leftover.memoryBytes, 0),
    quietSinceMs: Math.max(...leftovers.map((leftover) => leftover.quietSinceMs)),
    keepLabel: resolve(msg`Keep ${{ hours: AGENT_LEFTOVER_KEEP_HOURS }}h`),
  };
}
