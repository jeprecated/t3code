import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewListExternalTabsResult } from "@t3tools/contracts/preview";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { PreviewEmptyState } from "./PreviewEmptyState";

vi.mock("./useDiscoveredLocalServers", () => ({ useDiscoveredLocalServers: () => [] }));

const environmentId = "local" as EnvironmentId;
const threadRef: ScopedThreadRef = { environmentId, threadId: "thread-1" as ThreadId };

const shared: PreviewListExternalTabsResult = {
  available: true,
  connected: true,
  sharedWindows: 1,
  machineSelf: "lattice",
  tabs: [
    {
      provider: "porthole",
      tabId: "t1",
      windowId: "w1",
      url: "https://docs.test/guide",
      title: "Guide",
    },
  ],
};

function emptyState(firefox?: {
  listing: PreviewListExternalTabsResult;
  onAttach: (tabId?: string) => void;
}) {
  return (
    <PreviewEmptyState
      threadRef={threadRef}
      environmentId={environmentId}
      recentEntries={[]}
      onRemoveRecent={() => {}}
      onOpenUrl={() => {}}
      firefox={firefox ? { ...firefox, onRefresh: () => {} } : undefined}
    />
  );
}

describe("PreviewEmptyState Firefox tabs", () => {
  it("shows nothing about Firefox where Porthole does not run", async () => {
    await using screen = await render(emptyState());
    await expect.element(screen.getByText("No preview yet")).toBeVisible();
    expect(screen.getByText("Firefox tabs (Porthole)").query()).toBeNull();
  });

  it("lists shared tabs to attach, and opens a new one in a shared window", async () => {
    const onAttach = vi.fn();
    await using screen = await render(emptyState({ listing: shared, onAttach }));
    await userEvent.click(screen.getByRole("button", { name: /Guide/ }));
    expect(onAttach).toHaveBeenLastCalledWith("t1");
    await userEvent.click(screen.getByRole("button", { name: "New Firefox tab" }));
    expect(onAttach).toHaveBeenLastCalledWith();
  });

  it("explains how to share a window when none is shared", async () => {
    await using screen = await render(
      emptyState({ listing: { ...shared, sharedWindows: 0, tabs: [] }, onAttach: vi.fn() }),
    );
    await expect.element(screen.getByText(/No Firefox windows shared/)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "New Firefox tab" })).toBeDisabled();
  });
});
