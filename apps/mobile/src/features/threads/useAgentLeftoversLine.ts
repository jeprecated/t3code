import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { presentAgentLeftovers } from "@t3tools/client-runtime/state/agent-leftovers";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AgentLeftoversResolveInput } from "@t3tools/contracts/agentLeftovers";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import type { ThreadStatusLineModel } from "./thread-context-divider";

/** Idle processes the thread's agent left running, with the choice to close or keep them. */
export function useAgentLeftoversLine(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly supported: boolean;
}): ThreadStatusLineModel | null {
  const { environmentId, threadId } = input;
  const gt = useGT();
  const m = useMessages();
  const query = useEnvironmentQuery(
    input.supported
      ? previewEnvironment.agentLeftovers({ environmentId, input: { threadId } })
      : null,
  );
  const canResolve = useAtomValue(
    previewEnvironment.resolveAgentLeftovers.permissionAtom(environmentId),
  );
  const resolveLeftovers = useAtomCommand(previewEnvironment.resolveAgentLeftovers, {
    label: "agent leftovers",
    reportFailure: false,
  });
  const [closingIds, setClosingIds] = useState<ReadonlyArray<string>>([]);
  const presentation = presentAgentLeftovers(query.data?.leftovers ?? [], m);
  if (presentation === null) return null;
  const { ids, title, names, memoryBytes } = presentation;
  const closing = ids.some((id) => closingIds.includes(id));

  const choose = async (action: AgentLeftoversResolveInput["action"]) => {
    if (action === "close") setClosingIds(ids);
    const result = await resolveLeftovers({ environmentId, input: { threadId, ids, action } });
    setClosingIds([]);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    Dialog.alert(
      action === "close"
        ? gt`Could not close what the agent left running`
        : gt`Could not keep what the agent left running`,
      errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`Try again.`,
    );
  };
  const size = formatBytes(memoryBytes);
  const closeLabel = gt({ context: "verb, ends processes an agent left running" })`Close`;

  return {
    key: "agent-leftovers",
    icon: "terminal",
    label: `${title} · ${size}`,
    onOpen: () =>
      Dialog.alert(
        title,
        [names, size].filter((part) => part !== null).join("\n"),
        canResolve
          ? [
              { text: gt`Cancel`, style: "cancel" },
              { text: presentation.keepLabel, onPress: () => void choose("keep") },
              { text: closeLabel, style: "destructive", onPress: () => void choose("close") },
            ]
          : undefined,
      ),
    action: canResolve
      ? {
          label: closing ? gt`Closing...` : closeLabel,
          accessibilityLabel: gt`Close what the agent left running`,
          disabled: closing,
          onPress: () => void choose("close"),
        }
      : undefined,
  };
}
