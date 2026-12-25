import { useAtomValue } from "@effect/atom-react";
import {
  largeThreadUsage,
  presentThreadDiskUsage,
} from "@t3tools/client-runtime/state/thread-disk-usage";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LargeThreadDiskUsage } from "@t3tools/contracts/threadDiskUsage";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react";
import { HardDriveIcon } from "lucide-react";

import { formatBytes } from "../../lib/formatBytes";
import { environmentPresentations } from "../../state/presentation";
import { previewEnvironment } from "../../state/preview";

const UNSUPPORTED_ATOM = Atom.make(AsyncResult.initial<LargeThreadDiskUsage, never>()).pipe(
  Atom.withLabel("sidebar:thread-disk:unsupported"),
);

function useLargeThreadDisk(environmentId: EnvironmentId, threadId: ThreadId) {
  const m = useMessages();
  const supported = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) =>
      presentations.get(environmentId)?.serverConfig?.environment.capabilities.threadDiskUsage ===
      true,
  );
  const usage = useAtomValue(
    supported
      ? previewEnvironment.largeThreadDiskUsage({ environmentId, input: {} })
      : UNSUPPORTED_ATOM,
    (result) => largeThreadUsage(Option.getOrNull(AsyncResult.value(result)), threadId),
  );
  return usage === null ? null : presentThreadDiskUsage(usage, formatBytes, m);
}

/** Marks a thread that holds a lot of disk. */
export function SidebarThreadDiskIcon(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const disk = useLargeThreadDisk(props.environmentId, props.threadId);
  if (disk === null) return null;
  return (
    <HardDriveIcon
      role="img"
      aria-label={disk.summary}
      className="size-3 shrink-0 text-muted-foreground/65"
    />
  );
}

export function SidebarThreadDiskLine(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const disk = useLargeThreadDisk(props.environmentId, props.threadId);
  if (disk === null) return null;
  return (
    <div className="flex min-w-0 items-start gap-2">
      <HardDriveIcon aria-hidden className="mt-0.5 size-3 shrink-0 stroke-muted-foreground" />
      <div className="min-w-0 flex-1 wrap-break-word">
        {disk.summary}
        {disk.parts.map((part) => (
          <div key={part} className="text-muted-foreground">
            {part}
          </div>
        ))}
      </div>
    </div>
  );
}
