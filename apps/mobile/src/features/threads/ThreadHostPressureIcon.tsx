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
import { useGT, useMessages } from "gt-react-native";
import { Pressable } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { environmentPresentations } from "../../state/presentation";
import { previewEnvironment } from "../../state/preview";
import { environmentServerConfigsAtom } from "../../state/server";
import { hostPressureAgentUsage } from "../home/hostPressureAgentUsage";

export interface ThreadHostPressureNote {
  readonly icon: "exclamationmark.triangle" | "internaldrive";
  readonly title: string;
  readonly detail: string;
}

const DISK_UNSUPPORTED_ATOM = Atom.make(AsyncResult.initial<LargeThreadDiskUsage, never>()).pipe(
  Atom.withLabel("mobile:thread-disk:unsupported"),
);

/**
 * Set while the thread's agent is among the heaviest on a connected machine short on memory or CPU,
 * or else while the thread holds a lot of disk.
 */
export function useThreadHostPressureNote(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ThreadHostPressureNote | null {
  const gt = useGT();
  const m = useMessages();
  // Selects the server's own agent object and primitives, so only culprit rows re-render.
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
  const usage = hostPressureAgentUsage(gt, agent, rankedBy);
  return rankedBy === "memory"
    ? {
        icon: "exclamationmark.triangle",
        title: gt`Low on memory`,
        detail: gt`Using ${{ usage }} while this machine is low on memory. Stopping it helps the rest.`,
      }
    : {
        icon: "exclamationmark.triangle",
        title: gt`Machine overloaded`,
        detail: gt`Using ${{ usage }} while this machine is overloaded. Stopping it helps the rest.`,
      };
}

export function showThreadHostPressureNote(note: ThreadHostPressureNote) {
  Dialog.alert(note.title, note.detail);
}

/** Marks a thread whose agent is among the heaviest on a machine short on memory or CPU. */
export function ThreadHostPressureIcon(props: {
  readonly note: ThreadHostPressureNote;
  readonly tintColorClassName: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${props.note.title}. ${props.note.detail}`}
      hitSlop={8}
      onPress={() => showThreadHostPressureNote(props.note)}
      onLongPress={() => undefined}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <SymbolView
        name={props.note.icon}
        size={11}
        tintColorClassName={props.tintColorClassName}
        type="monochrome"
      />
    </Pressable>
  );
}
