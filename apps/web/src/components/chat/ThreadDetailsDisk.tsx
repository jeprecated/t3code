import { presentThreadDiskUsage } from "@t3tools/client-runtime/state/thread-disk-usage";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { LARGE_THREAD_DISK_BYTES, threadDiskBytes } from "@t3tools/contracts/threadDiskUsage";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { use } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { environmentPresentations } from "../../state/presentation";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { HiddenThreadContext } from "./backgroundThread";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { UsageRow } from "./ThreadDetailsUsage";

/** What the thread's worktree and its agents' temporary files take up. */
export function ThreadDetailsDisk({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const m = useMessages();
  const hiddenThread = use(HiddenThreadContext);
  const supported = useAtomValue(
    environmentPresentations.presentationAtom(environmentId),
    (presentation) => presentation?.serverConfig?.environment.capabilities.threadDiskUsage === true,
  );
  // Opening it can walk the whole worktree on the server, so a hidden thread does not ask.
  const query = useEnvironmentQuery(
    supported && !hiddenThread
      ? previewEnvironment.threadDiskUsage({ environmentId, input: { threadId } })
      : null,
  );
  const usage = query.data?.usage ?? null;
  if (usage === null || threadDiskBytes(usage) === 0) return null;
  const { total, parts } = presentThreadDiskUsage(usage, formatBytes, m);
  return (
    <ThreadDetailsSection
      headingId="thread-details-disk-heading"
      title={gt`Disk use`}
      showHeading={false}
      data-thread-details-compact-rows
    >
      <div className="grid grid-cols-[auto_minmax(1.5rem,1fr)_auto] gap-x-3 text-xs">
        <UsageRow
          label={gt`Thread on disk`}
          fill={null}
          tone={threadDiskBytes(usage) >= LARGE_THREAD_DISK_BYTES ? "warning" : null}
          muted
          value={total}
          description={parts}
          tooltip={
            <div className="flex flex-col gap-0.5">
              {parts.map((part) => (
                <span key={part} className="text-foreground">
                  {part}
                </span>
              ))}
              <span className="text-muted-foreground">
                {gt`Files shared with other worktrees count in each.`}
              </span>
            </div>
          }
        />
      </div>
    </ThreadDetailsSection>
  );
}
