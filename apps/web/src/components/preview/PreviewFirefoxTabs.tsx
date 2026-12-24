import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewListExternalTabsResult } from "@t3tools/contracts/preview";
import { parseUrl } from "@t3tools/shared/url";
import { T, useGT, Var } from "gt-react";
import { AppWindow, Plus, RefreshCw } from "lucide-react";

import { Button } from "~/components/ui/button";
import { DiscoveryList, DiscoveryListRow } from "../ui/discovery-list";

import { PreviewFaviconIcon } from "./PreviewFaviconIcon";

interface Props {
  readonly threadRef: ScopedThreadRef;
  readonly listing: PreviewListExternalTabsResult;
  readonly onRefresh: () => void;
  readonly onAttach: (tabId?: string) => void;
}

/** Shared Firefox tabs to attach, shown only where Porthole runs on the environment. */
export function PreviewFirefoxTabs({ threadRef, listing, onRefresh, onAttach }: Props) {
  const gt = useGT();
  const canOpen = listing.connected && listing.sharedWindows > 0;
  return (
    <div className="flex flex-col gap-3" data-testid="preview-firefox-tabs">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <AppWindow className="size-4 shrink-0" />
        <h2 className="min-w-0 flex-1 font-medium">
          <T>Firefox tabs (Porthole)</T>
        </h2>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          type="button"
          aria-label={gt`Refresh Firefox tabs`}
          onClick={onRefresh}
        >
          <RefreshCw />
        </Button>
        <Button
          variant="outline"
          size="compact"
          type="button"
          disabled={!canOpen}
          onClick={() => onAttach()}
        >
          <Plus />
          <T>New Firefox tab</T>
        </Button>
      </div>
      {!listing.connected ? (
        <p className="px-1 text-xs text-muted-foreground">
          {listing.statusMessage ?? gt`Porthole is not connected to Firefox.`}
        </p>
      ) : listing.sharedWindows === 0 ? (
        <p className="px-1 text-xs text-muted-foreground">
          {listing.machineSelf ? (
            <T>
              No Firefox windows shared. Run <code>porthole browser share</code> on{" "}
              <Var>{listing.machineSelf}</Var> to share a window.
            </T>
          ) : (
            <T>
              No Firefox windows shared. Run <code>porthole browser share</code> to share a window.
            </T>
          )}
        </p>
      ) : listing.tabs.length > 0 ? (
        <DiscoveryList>
          {listing.tabs.map((tab) => (
            <DiscoveryListRow
              key={tab.tabId}
              onClick={() => onAttach(tab.tabId)}
              icon={<PreviewFaviconIcon threadRef={threadRef} url={tab.url} />}
              title={tab.title || tab.url}
              description={parseUrl(tab.url)?.host || tab.url}
            />
          ))}
        </DiscoveryList>
      ) : null}
    </div>
  );
}
