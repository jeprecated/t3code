import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { presentAgentLeftovers } from "@t3tools/client-runtime/state/agent-leftovers";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AgentLeftoversResolveInput } from "@t3tools/contracts/agentLeftovers";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatBytes } from "@t3tools/shared/formatBytes";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { previewEnvironment } from "../../state/preview.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { GlassSurface } from "../../ui/GlassSurface.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";

/** Idle processes the thread's agent left running, with the choice to close or keep them. */
export function AgentLeftoversLine({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const theme = useTheme();
  const m = useMessages();
  const list = Option.getOrNull(
    AsyncResult.value(
      useAtomValue(previewEnvironment.agentLeftovers({ environmentId, input: { threadId } })),
    ),
  );
  const canResolve = useAtomValue(
    previewEnvironment.resolveAgentLeftovers.permissionAtom(environmentId),
  );
  const [closingIds, setClosingIds] = useState<ReadonlyArray<string>>([]);
  const presentation = presentAgentLeftovers(list?.leftovers ?? [], m);
  if (presentation === null) return null;
  const { ids, title, names, memoryBytes, keepLabel } = presentation;
  const closing = ids.some((id) => closingIds.includes(id));
  const size = formatBytes(memoryBytes);
  const closeLabel = m(msg({ context: "verb, ends processes an agent left running" })`Close`);

  const choose = async (action: AgentLeftoversResolveInput["action"]) => {
    if (action === "close") setClosingIds(ids);
    const result = await runAtomCommand(
      appAtomRegistry,
      previewEnvironment.resolveAgentLeftovers,
      { environmentId, input: { threadId, ids, action } },
      { reportFailure: false },
    );
    setClosingIds([]);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    void showAlert(
      action === "close"
        ? mNow(msg("Could not close what the agent left running"))
        : mNow(msg("Could not keep what the agent left running")),
      errorDisplayMessage(squashAtomCommandFailure(result), mNow) ?? mNow(msg("Try again.")),
    );
  };
  const open = async () => {
    const message = [names, size].filter((part) => part !== null).join("\n");
    if (!canResolve) return void showAlert(title, message);
    const index = await showAlert(title, message, [
      { title: m(msg("Cancel")), style: "cancel" },
      { title: keepLabel },
      { title: closeLabel, style: "destructive" },
    ]);
    if (index === 1) await choose("keep");
    if (index === 2) await choose("close");
  };

  return (
    <GlassSurface
      cornerRadius={22}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: 44,
        paddingLeft: 14,
        paddingRight: 6,
      }}
    >
      <Pressable
        onPress={() => void open()}
        layout={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 }}
      >
        <Icon name="terminal" size={13} color={theme.foreground} />
        <Text
          fontSize={13}
          fontWeight="medium"
          color={theme.foreground}
          numberOfLines={1}
          iosRenderer="label"
          layout={{ flex: 1 }}
        >
          {`${title} · ${size}`}
        </Text>
      </Pressable>
      {canResolve ? (
        <Pressable
          onPress={() => {
            if (!closing) void choose("close");
          }}
          accessibilityTitle={m(msg("Close what the agent left running"))}
          layout={{ height: 32, justifyContent: "center", paddingLeft: 12, paddingRight: 12 }}
          style={{
            background: theme.secondaryButton,
            cornerRadius: 16,
            opacity: closing ? 0.4 : 1,
          }}
        >
          <Text fontSize={13} fontWeight="medium" color={theme.secondaryButtonForeground}>
            {closing ? m(msg("Closing...")) : closeLabel}
          </Text>
        </Pressable>
      ) : null}
    </GlassSurface>
  );
}
