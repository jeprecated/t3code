import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewListExternalTabsResult } from "@t3tools/contracts/preview";
import { useGT, useMessages } from "gt-react";

import { useRightPanelStore } from "~/rightPanelStore";
import { previewEnvironment } from "~/state/preview";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { toastManager } from "~/components/ui/toast";

import { openPreviewSession } from "./openPreviewSession";

export interface FirefoxTabs {
  /** Null until known, and where Porthole does not run on the environment. */
  readonly listing: PreviewListExternalTabsResult | null;
  readonly refresh: () => void;
  /** Attaches a shared tab, or opens a new one in a shared window without `tabId`. */
  readonly attach: (tabId?: string) => Promise<string | null>;
}

/** The user's Firefox tabs that Porthole shares on the thread's environment. */
export function useFirefoxTabs(threadRef: ScopedThreadRef): FirefoxTabs {
  const gt = useGT();
  const resolve = useMessages();
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope);
  const open = useAtomCommand(previewEnvironment.open);
  const query = useEnvironmentQuery(
    canOperate
      ? previewEnvironment.externalTabs({ environmentId: threadRef.environmentId, input: {} })
      : null,
    resolve,
  );
  const listing = canOperate && query.data?.available ? query.data : null;

  const attach = async (tabId?: string) => {
    const result = await openPreviewSession({
      openPreview: open,
      threadRef,
      external: { provider: "porthole", ...(tabId === undefined ? {} : { tabId }) },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt`Unable to open the Firefox tab`,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`An error occurred.`,
        });
      }
      query.refresh();
      return null;
    }
    useRightPanelStore.getState().openBrowser(threadRef, result.value.tabId);
    return result.value.tabId;
  };

  return { listing, refresh: query.refresh, attach };
}
