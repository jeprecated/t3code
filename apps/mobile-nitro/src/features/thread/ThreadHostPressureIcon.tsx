import { useAtomValue } from "@effect/atom-react";
import {
  largeThreadUsage,
  presentThreadDiskUsage,
} from "@t3tools/client-runtime/state/thread-disk-usage";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { hostPressureCulprit, hostPressureRanking } from "@t3tools/contracts/resourceTelemetry";
import type { LargeThreadDiskUsage } from "@t3tools/contracts/threadDiskUsage";
import { formatBytes } from "@t3tools/shared/formatBytes";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { previewEnvironment } from "../../state/preview.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";
import { hostPressureAgentUsage } from "../home/hostPressureAgentUsage.ts";

export interface ThreadHostPressureNote {
  readonly icon: "exclamationmark.triangle" | "internaldrive";
  readonly title: string;
  readonly detail: string;
}

const DISK_UNSUPPORTED_ATOM = Atom.make(AsyncResult.initial<LargeThreadDiskUsage, never>()).pipe(
  Atom.withLabel("mobile-nitro:thread-disk:unsupported"),
);

/**
 * Set while the thread's agent is among the heaviest on a connected machine short on memory or CPU,
 * or else while the thread holds a lot of disk.
 */
export function useThreadHostPressureNote(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ThreadHostPressureNote | null {
  const m = useMessages();
  const agent = useAtomValue(environmentServerConfigsAtom, (configs) =>
    hostPressureCulprit(configs.get(environmentId)?.hostPressure, threadId),
  );
  const rankedBy = useAtomValue(environmentServerConfigsAtom, (configs) => {
    const pressure = configs.get(environmentId)?.hostPressure;
    return pressure === undefined ? "memory" : hostPressureRanking(pressure);
  });
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  const supportsDisk = useAtomValue(
    environmentServerConfigsAtom,
    (configs) => configs.get(environmentId)?.environment.capabilities.threadDiskUsage === true,
  );
  const disk = useAtomValue(
    supportsDisk
      ? previewEnvironment.largeThreadDiskUsage({ environmentId, input: {} })
      : DISK_UNSUPPORTED_ATOM,
    (result) => largeThreadUsage(Option.getOrNull(AsyncResult.value(result)), threadId),
  );
  if (!connected) return null;
  if (agent === null) {
    if (disk === null) return null;
    const { summary, parts } = presentThreadDiskUsage(disk, formatBytes, m);
    return { icon: "internaldrive", title: summary, detail: parts.join("\n") };
  }
  const usage = hostPressureAgentUsage(m, agent, rankedBy);
  return rankedBy === "memory"
    ? {
        icon: "exclamationmark.triangle",
        title: m(msg("Low on memory")),
        detail: m(
          msg`Using ${{ usage }} while this machine is low on memory. Stopping it helps the rest.`,
        ),
      }
    : {
        icon: "exclamationmark.triangle",
        title: m(msg("Machine overloaded")),
        detail: m(
          msg`Using ${{ usage }} while this machine is overloaded. Stopping it helps the rest.`,
        ),
      };
}

export function showThreadHostPressureNote(note: ThreadHostPressureNote): void {
  alert(note.title, note.detail);
}

/** Marks a thread whose agent is among the heaviest on a machine short on memory or CPU. */
export function ThreadHostPressureIcon(props: {
  readonly note: ThreadHostPressureNote;
  readonly color?: string;
  readonly opacity?: number;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={() => showThreadHostPressureNote(props.note)}
      accessibilityTitle={`${props.note.title}. ${props.note.detail}`}
      layout={{ padding: 2 }}
    >
      <Icon
        name={props.note.icon}
        size={11}
        color={props.color ?? theme.warningForeground}
        opacity={props.opacity}
      />
    </Pressable>
  );
}
