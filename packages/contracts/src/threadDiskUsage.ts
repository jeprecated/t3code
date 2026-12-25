import * as Schema from "effect/Schema";

import { NonNegativeInt, ThreadId } from "./baseSchemas.ts";

/** What a thread and its subagents hold on disk, as last measured. */
export const ThreadDiskUsage = Schema.Struct({
  threadId: ThreadId,
  /** Worktrees of the thread; 0 when it works in the project's own checkout. */
  worktreeBytes: NonNegativeInt,
  /** The agents' temporary folders. */
  scratchBytes: NonNegativeInt,
  /** Server epoch milliseconds. */
  measuredAtMs: NonNegativeInt,
});
export type ThreadDiskUsage = typeof ThreadDiskUsage.Type;

export const ThreadDiskUsageSnapshot = Schema.Struct({ usage: Schema.NullOr(ThreadDiskUsage) });
export type ThreadDiskUsageSnapshot = typeof ThreadDiskUsageSnapshot.Type;

export const LargeThreadDiskUsage = Schema.Struct({ threads: Schema.Array(ThreadDiskUsage) });
export type LargeThreadDiskUsage = typeof LargeThreadDiskUsage.Type;

/** From here on, thread lists mark the thread. A worktree with its dependencies is well below it. */
export const LARGE_THREAD_DISK_BYTES = 10 * 1024 ** 3;

export const threadDiskBytes = (
  usage: Pick<ThreadDiskUsage, "worktreeBytes" | "scratchBytes">,
): number => usage.worktreeBytes + usage.scratchBytes;
