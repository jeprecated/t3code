import {
  type EnvironmentId,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2RemoteTaskChild,
  type ScopedThreadRef,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { backgroundWorkOutputSource } from "@t3tools/client-runtime/state/thread-execution";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { T, useGT } from "gt-react";
import { useState } from "react";
import type { CommandOutputView } from "@t3tools/client-runtime/state/command-output";

import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { Button, InlineButton } from "../ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import {
  CommandOutputPanel,
  useBackgroundTaskOutput,
  useCommandOutputStreaming,
} from "./CommandOutputPanel";
import { ShellCommandBlock } from "./ShellCommandBlock";

function RemoteSubagentOpenButton(props: {
  readonly parentRef: ScopedThreadRef;
  readonly remoteChild: OrchestrationV2RemoteTaskChild;
  readonly title: string;
  readonly onOpened: () => void;
}) {
  const opener = useLinkedThreadOpener(props.parentRef, props.remoteChild, props.title);
  const trigger = useSideThreadTrigger();
  if (!opener) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      {...trigger(
        (intent) => {
          props.onOpened();
          opener.open(intent);
        },
        { panel: opener.mode === "linked" },
      )}
    >
      <T>Open subagent</T>
    </Button>
  );
}

/** Where a section's live output streams from: a running command row, or a background command by task. */
type BackgroundWorkOutput =
  | { readonly threadId: ThreadId; readonly itemId: TurnItemId }
  | { readonly threadId: ThreadId; readonly taskId: string };

const backgroundWorkOutputKey = (output: BackgroundWorkOutput) =>
  "itemId" in output ? `item:${output.itemId}` : `task:${output.taskId}`;

export function BackgroundWorkDetails(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
  readonly turnItems: ThreadStructure["turnItems"];
  readonly onOpenThread: (
    threadId: ThreadId,
    environmentId?: EnvironmentId,
    intent?: SideThreadOpenIntent,
  ) => void;
  /** The single task's text as the line shows it; without it, Details is always offered. */
  readonly lineLabel: string | undefined;
}) {
  const gt = useGT();
  const trigger = useSideThreadTrigger();
  const kindLabel = (kind: string) => {
    switch (kind) {
      case "subagent":
        return gt({ context: "kind of background work" })`subagent`;
      case "command":
        return gt({ context: "kind of background work" })`command`;
      case "monitor":
        return gt({ context: "kind of background work" })`monitor`;
      case "background_task":
        return gt({ context: "kind of background work" })`background task`;
      default:
        return kind.replaceAll("_", " ");
    }
  };
  const [open, setOpen] = useState(false);
  const streamsOutput = useCommandOutputStreaming(props.environmentId);
  const parentRef = scopeThreadRef(props.environmentId, props.threadId);
  const streamsTaskOutput = useBackgroundTaskOutput(props.environmentId);
  const sections = props.tasks.map((task) => {
    const item = props.turnItems.findLast((candidate) =>
      task.itemId === undefined
        ? (candidate.nativeItemRef?.nativeId || candidate.id) === (task.nativeItemId ?? task.taskId)
        : candidate.id === task.itemId,
    );
    const command = task.command ?? (item?.type === "command_execution" ? item.input : undefined);
    const description = task.description?.trim();
    const describedApart = !!description && description !== command?.trim();
    const title = describedApart
      ? description
      : command
        ? gt({ context: "title of a background shell command" })`Command`
        : kindLabel(task.kind);
    // The row this section resolved streams its own output; otherwise a provider-listed command
    // without one (Claude's background Bash) is read by task id.
    const runningRow =
      item?.type === "command_execution" && item.status === "running" ? item : undefined;
    const source = runningRow ? undefined : backgroundWorkOutputSource(task, props.turnItems);
    const output: BackgroundWorkOutput | undefined = runningRow
      ? streamsOutput
        ? {
            threadId: task.sourceThreadId ?? runningRow.threadId ?? props.threadId,
            itemId: runningRow.id,
          }
        : undefined
      : source?.kind === "item" && streamsOutput
        ? { threadId: source.threadId ?? props.threadId, itemId: source.itemId }
        : source?.kind === "task" && streamsTaskOutput
          ? { threadId: props.threadId, taskId: source.taskId }
          : undefined;
    const childThreadId = task.kind === "subagent" ? task.childThreadId : undefined;
    const remoteChild =
      task.kind === "subagent" && item?.type === "subagent" ? item.remoteChild : undefined;
    const addsToLine =
      (describedApart && description !== props.lineLabel) ||
      (!!command && command.trim() !== props.lineLabel) ||
      !!childThreadId ||
      !!remoteChild;
    return {
      task,
      item,
      command,
      title,
      output,
      childThreadId,
      remoteChild,
      addsToLine,
    };
  });
  const [only] = sections.length === 1 ? sections : [];
  const [outputSeenFor, setOutputSeenFor] = useState<string | null>(null);
  const onlyOutputKey = only?.output === undefined ? undefined : backgroundWorkOutputKey(only.output);
  // Only the output says whether a running command has printed anything, so watch it until the
  // first text arrives, then stop. A silent command sends nothing after the first frame.
  const probedKey =
    only && !only.addsToLine && onlyOutputKey !== outputSeenFor ? onlyOutputKey : undefined;
  const probedOutput = probedKey ? only?.output : undefined;
  const probe = useEnvironmentQuery<CommandOutputView, unknown>(
    probedOutput === undefined
      ? null
      : "itemId" in probedOutput
        ? orchestrationEnvironment.v2.commandOutput({
            environmentId: props.environmentId,
            input: { threadId: probedOutput.threadId, itemId: probedOutput.itemId },
          })
        : orchestrationEnvironment.v2.backgroundTaskOutput({
            environmentId: props.environmentId,
            input: { threadId: probedOutput.threadId, taskId: probedOutput.taskId },
          }),
  );
  if (probedKey && probe.data && probe.data.output.text.length > 0) {
    setOutputSeenFor(probedKey);
  }
  const repeatsLine =
    !!only && !only.addsToLine && (!onlyOutputKey || onlyOutputKey !== outputSeenFor);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        // Opening a dialog that only repeats the line is noise, unless the line is cut off.
        render={
          <InlineButton
            className={repeatsLine ? "hidden in-data-text-cut-off:inline-flex" : undefined}
          />
        }
      >
        <T>Details</T>
      </DialogTrigger>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Background work</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-5">
            {sections.map(({ task, command, title, output, childThreadId, remoteChild }) => (
                <section key={task.taskId} className="space-y-2 text-sm">
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="font-medium">{title}</h3>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {backgroundWorkHoldsCompletion([task])
                        ? gt({ context: "status of background work" })`Waiting`
                        : gt({ context: "status of background work" })`Running`}
                    </span>
                  </div>
                  {command ? (
                    <div className="rounded-md border border-border bg-muted/20 p-3 font-mono text-xs whitespace-pre-wrap break-words">
                      <ShellCommandBlock command={command} />
                    </div>
                  ) : null}
                  {output ? (
                    <div className="font-mono text-xs whitespace-pre-wrap break-words">
                      <CommandOutputPanel
                        environmentId={props.environmentId}
                        {...output}
                      />
                    </div>
                  ) : null}
                  {childThreadId ? (
                    <Button
                      size="sm"
                      variant="outline"
                      {...trigger((intent) => {
                        setOpen(false);
                        props.onOpenThread(childThreadId, undefined, intent);
                      })}
                    >
                      <T>Open subagent</T>
                    </Button>
                  ) : remoteChild ? (
                    <RemoteSubagentOpenButton
                      parentRef={parentRef}
                      remoteChild={remoteChild}
                      title={title}
                      onOpened={() => setOpen(false)}
                    />
                  ) : null}
                </section>
              ),
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
