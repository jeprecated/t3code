import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { presentAgentLeftovers } from "@t3tools/client-runtime/state/agent-leftovers";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AgentLeftoversResolveInput } from "@t3tools/contracts/agentLeftovers";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages, Var } from "gt-react";
import { HourglassIcon } from "lucide-react";
import { useState } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { tickLiveDuration } from "../../lib/tickTextContent";
import { environmentPresentations } from "../../state/presentation";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { InlineButton } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { ThreadNowItem } from "./ThreadNow";

/** Idle processes the thread's agent left running, with the choice to close or keep them. */
export function useAgentLeftoversNow(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
  locale: string | undefined,
): ThreadNowItem | null {
  const gt = useGT();
  const m = useMessages();
  const supported = useAtomValue(
    environmentPresentations.presentationAtom(environmentId),
    (presentation) => presentation?.serverConfig?.environment.capabilities.agentLeftovers === true,
  );
  const query = useEnvironmentQuery(
    supported && threadId !== null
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
  if (presentation === null || threadId === null) return null;
  const { ids } = presentation;
  const closing = ids.some((id) => closingIds.includes(id));

  const choose = async (action: AgentLeftoversResolveInput["action"]) => {
    if (action === "close") setClosingIds(ids);
    const result = await resolveLeftovers({ environmentId, input: { threadId, ids, action } });
    setClosingIds([]);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title:
          action === "close"
            ? gt`Could not close what the agent left running`
            : gt`Could not keep what the agent left running`,
        description: thrownErrorMessage(error, m) ?? String(error),
      }),
    );
  };

  return {
    id: `agent-leftovers:${threadId}`,
    icon: <HourglassIcon />,
    title: presentation.title,
    description: (
      <>
        {formatBytes(presentation.memoryBytes)}
        {presentation.names === null ? null : ` · ${presentation.names}`}
      </>
    ),
    actions: (
      <>
        <T>
          <span className="tabular-nums">
            idle{" "}
            <Var>
              <span ref={tickLiveDuration(presentation.quietSinceMs, m, locale)} />
            </Var>
          </span>
        </T>
        {canResolve ? (
          <>
            <InlineButton disabled={closing} onClick={() => void choose("close")}>
              {closing ? (
                <T>Closing...</T>
              ) : (
                <T context="verb, ends processes an agent left running">Close</T>
              )}
            </InlineButton>
            <InlineButton tone="muted" disabled={closing} onClick={() => void choose("keep")}>
              {presentation.keepLabel}
            </InlineButton>
          </>
        ) : null}
      </>
    ),
  };
}
