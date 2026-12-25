import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type LargeThreadDiskUsage,
  threadDiskBytes,
  type ThreadDiskUsage,
} from "@t3tools/contracts/threadDiskUsage";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

/** The server's own object, so a selector re-renders only the marked thread's row. */
export const largeThreadUsage = (
  large: LargeThreadDiskUsage | null | undefined,
  threadId: ThreadId,
): ThreadDiskUsage | null => large?.threads.find((entry) => entry.threadId === threadId) ?? null;

/** Each app passes its own size format, which follows its locale. */
export function presentThreadDiskUsage(
  usage: ThreadDiskUsage,
  formatBytes: (bytes: number) => string,
  resolve: M = mSource,
) {
  const total = formatBytes(threadDiskBytes(usage));
  return {
    total,
    parts: [
      ...(usage.worktreeBytes > 0
        ? [resolve(msg`Worktree: ${{ size: formatBytes(usage.worktreeBytes) }}`)]
        : []),
      ...(usage.scratchBytes > 0
        ? [resolve(msg`Agents' temporary files: ${{ size: formatBytes(usage.scratchBytes) }}`)]
        : []),
    ],
    summary: resolve(msg`Uses ${{ size: total }} on disk`),
  };
}
