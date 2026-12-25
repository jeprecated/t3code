import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestLinkedThreadsResult } from "@t3tools/contracts/pullRequest";

import type { DraftId } from "./composerDraftStore";
import {
  dispatchCommandPalette,
  isCommandPaletteMounted,
  isCommandPalettePopupMounted,
} from "./commandPaletteStore";

export interface CommandPaletteLinkedThreads {
  readonly environmentId: EnvironmentId;
  readonly threads: PullRequestLinkedThreadsResult["threads"];
}

export interface CommandPaletteOpenDetail {
  readonly open?: "add-project" | "new-thread-in" | "new-thread-preset" | "new-thread-in-group";
  /** With add-project: the draft the new project is picked for. */
  readonly draftId?: DraftId | null;
  /** With new-thread-in-group: the group pop-out window whose groups are offered. */
  readonly popoutKey?: string;
  readonly newThreadMode?: "project" | "scratch" | "preset";
  readonly presetId?: string;
  readonly query?: string;
  readonly linkedThreads?: CommandPaletteLinkedThreads;
}

export function openCommandPalette(detail: CommandPaletteOpenDetail = {}): void {
  // With no palette on screen (e.g. /pair) the request is dropped; kept in the
  // store, it would pop a stale palette once the app shell mounts.
  if (!isCommandPaletteMounted()) return;
  if (detail.open === "new-thread-in") {
    dispatchCommandPalette({ _tag: "OpenNewThreadIn" });
  } else if (detail.open === "new-thread-preset") {
    dispatchCommandPalette({ _tag: "OpenNewThreadPreset" });
  } else if (detail.open === "new-thread-in-group" && detail.popoutKey) {
    dispatchCommandPalette({
      _tag: "OpenNewThreadInGroup",
      popoutKey: detail.popoutKey,
      mode: detail.newThreadMode ?? "project",
      ...(detail.presetId ? { presetId: detail.presetId } : {}),
    });
  } else if (detail.open === "add-project") {
    dispatchCommandPalette({
      _tag: "OpenAddProject",
      ...(detail.draftId ? { draftId: detail.draftId } : {}),
    });
  } else if (detail.query !== undefined) {
    dispatchCommandPalette({
      _tag: "OpenSearch",
      query: detail.query,
      ...(detail.linkedThreads ? { linkedThreads: detail.linkedThreads } : {}),
    });
  } else {
    dispatchCommandPalette({ _tag: "SetOpen", open: true });
  }
}

/**
 * True while the palette popup is on screen in `view` (defaults to the main window), including its
 * closing animation.
 */
export function isCommandPaletteOpen(view?: Window): boolean {
  return isCommandPalettePopupMounted(view);
}
