// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalDateInEffect:off - Tab bookkeeping mirrors the Chromium tabs' wall-clock fields and runs in socket callbacks.
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  PORTHOLE_BROWSER_PROFILE_ID,
  PreviewExternalBrowserError,
  type PreviewListExternalTabsResult,
  type PreviewOpenInput,
  type PreviewSessionSnapshot,
} from "@t3tools/contracts/preview";
import type {
  PreviewAutomationActionEvent,
  PreviewAutomationClickInput,
  PreviewAutomationDragInput,
  PreviewAutomationEvaluateInput,
  PreviewAutomationHoverInput,
  PreviewAutomationNavigateInput,
  PreviewAutomationOpenInput,
  PreviewAutomationPressInput,
  PreviewAutomationRequest,
  PreviewAutomationScrollInput,
  PreviewAutomationSelectInput,
  PreviewAutomationSnapshotInput,
  PreviewAutomationStatus,
  PreviewAutomationTypeInput,
  PreviewAutomationUploadInput,
  PreviewAutomationWaitForInput,
} from "@t3tools/contracts/previewAutomation";
import { normalizePreviewUrl } from "@t3tools/shared/preview";
import * as NodeCrypto from "node:crypto";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as PreviewManager from "./Manager.ts";
import * as PortholeBrowser from "./PortholeBrowser.ts";
import { ServerBrowserOperationError } from "./ServerBrowserPage.ts";
import type { ServerBrowserViewer, ServerBrowserViewerOutput } from "./ServerBrowser.ts";
import { BrowserControlInterrupted, SessionControl } from "./SessionControl.ts";

const VIEWER_OUTPUT_LIMIT = 64;
const ACTION_TIMELINE_LIMIT = 50;
const STATUS_CACHE_MS = 10_000;
const STATUS_REFRESH = Duration.seconds(2);
/** Exceeds Porthole's 10s per-input timeout so a slow input finishes cleanly before fallback drop. */
const RELEASE_DRAIN_TIMEOUT_MS = 12_000;
/** Exceeds Porthole's 2s `releaseHeld` timeout so half-close waits for Porthole's peer teardown. */
const PEER_CLOSE_TIMEOUT_MS = 5_000;
const OPEN_NAVIGATE_TIMEOUT_MS = 45_000;
/** `preview_status` stays quick; a slow first read still fills the cache for the next one. */
const PROFILE_STATUS_WAIT = Duration.millis(400);
const EVALUATE_MAX_BYTES = 64 * 1024;
/** Mutations wait on the tab's queue like the Chromium tabs' do; reads only observe. */
const READ_OPERATIONS: ReadonlySet<PreviewAutomationRequest["operation"]> = new Set([
  "status",
  "snapshot",
  "waitFor",
]);
const UNSUPPORTED: ReadonlySet<PreviewAutomationRequest["operation"]> = new Set([
  "resize",
  "setColorScheme",
  "dialog",
  "recordingStart",
  "recordingStop",
]);
const PORTHOLE_PROFILE = { id: PORTHOLE_BROWSER_PROFILE_ID, name: "Firefox (Porthole)" } as const;
/** Viewer input Porthole's stream understands; size changes belong to the real Firefox window. */
const FORWARDED_INPUT = new Set([
  "mouse",
  "wheel",
  "key",
  "text",
  "navigate",
  "history",
  "reload",
  "probe",
]);

interface PortholeViewer {
  readonly id: string;
  readonly canOperate: boolean;
  readonly push: (output: ServerBrowserViewerOutput) => void;
}

export interface PortholeTab {
  readonly threadId: ThreadId;
  readonly tabId: string;
  readonly portholeTabId: string;
  readonly control: SessionControl;
  automationOwner: string | null;
  /** An agent opened it in Firefox, so the agent closing it closes it there too. */
  openedByAgent: boolean;
  readonly createdAt: number;
  usedAt: number;
  readonly viewers: Set<PortholeViewer>;
  readonly actionTimeline: Array<PreviewAutomationActionEvent>;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  viewport: { readonly width: number; readonly height: number } | null;
  lastReport: string | null;
  closed: boolean;
}

const key = (threadId: string, tabId: string) => `${threadId}\u0000${tabId}`;
const sessionFor = (threadId: string) => `t3:${threadId}`;

export const isPortholeSnapshot = (snapshot: Pick<PreviewSessionSnapshot, "external">) =>
  snapshot.external?.provider === "porthole";

export const isPortholeProfile = (requested: string | undefined) => {
  const wanted = requested?.trim().toLowerCase();
  return wanted === PORTHOLE_BROWSER_PROFILE_ID || wanted === PORTHOLE_PROFILE.name.toLowerCase();
};

const toExternalError = (error: PortholeBrowser.PortholeBrowserError) =>
  new PreviewExternalBrowserError({
    provider: "porthole",
    reason:
      error.code === "unavailable"
        ? "unavailable"
        : error.code === "not_connected"
          ? "not-connected"
          : error.code === "no_access"
            ? "no-access"
            : error.code === "tab_not_found"
              ? "tab-not-found"
              : "failed",
    cause: error,
  });

/** Porthole's error, in the shape the broker classifies for agents. */
const toOperationError = (error: PortholeBrowser.PortholeBrowserError) => {
  switch (error.code) {
    case "stale_ref":
      return new ServerBrowserOperationError({
        tag: "PreviewAutomationInvalidSelectorError",
        message: error.message,
        detail: { staleRef: true },
      });
    case "tab_not_found":
      return new ServerBrowserOperationError({
        tag: "PreviewAutomationTabNotFoundError",
        message: "This Firefox tab is no longer open or shared.",
      });
    case "timeout":
      return new ServerBrowserOperationError({
        tag: "PreviewAutomationTimeoutError",
        message: error.message,
      });
    default:
      return new ServerBrowserOperationError({
        tag: "PreviewAutomationExecutionError",
        message: error.message,
      });
  }
};

/** `aria-ref=e3`, `@e3` or `e3` from a snapshot names a ref; anything else is CSS. */
const parsePortholeTarget = (
  input: { readonly locator?: string | undefined; readonly selector?: string | undefined },
  field: "locator" | "selector" = input.locator !== undefined ? "locator" : "selector",
): PortholeBrowser.PortholeTarget | undefined => {
  const raw = (field === "locator" ? input.locator : input.selector)?.trim();
  if (raw === undefined) return undefined;
  const ref = /^(?:aria-ref\s*=\s*)?@?e(\d+)$/i.exec(raw);
  if (ref) return { ref: Number(ref[1]) };
  const css = /^css\s*=\s*(.+)$/is.exec(raw);
  if (css) return { selector: css[1]!.trim() };
  if (field === "locator" && /^[a-z][a-z-]*\s*=/i.test(raw)) {
    throw new ServerBrowserOperationError({
      tag: "PreviewAutomationInvalidSelectorError",
      message:
        "Firefox tabs take aria-ref=<ref> from preview_snapshot or a CSS selector, not Playwright locators.",
      detail: { selectorKind: field, selectorLength: raw.length },
    });
  }
  return { selector: raw };
};

/** Porthole lists one line per element, `@e3 button "Save" [disabled]`, as T3's ARIA-style tree. */
const portholeAccessibilityTree = (lines: ReadonlyArray<string>) =>
  lines
    .map((line) => {
      const match = /^@e(\d+)\s+(\S+)\s*(.*)$/.exec(line);
      return match
        ? `- ${match[2]} ${match[3]} [ref=e${match[1]}]`.replace(/\s+\[ref/, " [ref")
        : `- ${line}`;
    })
    .join("\n");

/**
 * Firefox tabs shared through Porthole, kept beside the Chromium tabs of `ServerBrowser`. They use
 * the same streamed viewer and the same `SessionControl`, so takeovers behave identically.
 */
export const make = Effect.gen(function* () {
  const porthole = yield* PortholeBrowser.PortholeBrowser;
  const manager = yield* PreviewManager.PreviewManager;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const runSyncExit = Effect.runSyncExitWith(yield* Effect.context<never>());
  const tabs = new Map<string, PortholeTab>();
  const attachLock = yield* Semaphore.make(1);
  const openLock = yield* Semaphore.make(1);
  const pendingBlankIds = new Set<string>();
  // Tabs whose previous viewer stream timed out without peer EOF; stay blocked until closed in Firefox.
  const unconfirmedDrains = new Set<string>();
  // One SessionControl per real Firefox tab so duplicate attachments across threads cannot both act.
  const sharedControls = new Map<
    string,
    { readonly control: SessionControl; readonly tabs: Set<PortholeTab> }
  >();
  let cachedStatus: {
    readonly at: number;
    readonly status: PortholeBrowser.PortholeStatus | null;
  } | null = null;

  let refreshing: Promise<PortholeBrowser.PortholeStatus | null> | null = null;
  // One read at a time fills the cache, even after a caller that stopped waiting has gone.
  const status = Effect.promise(() => {
    if (cachedStatus && Date.now() - cachedStatus.at < STATUS_CACHE_MS)
      return Promise.resolve(cachedStatus.status);
    refreshing ??= runPromise(
      porthole.status.pipe(
        Effect.map((status) => status as PortholeBrowser.PortholeStatus | null),
        Effect.orElseSucceed(() => null),
      ),
    ).then((status) => {
      if (status && !status.connected) unconfirmedDrains.clear();
      cachedStatus = { at: Date.now(), status };
      refreshing = null;
      return status;
    });
    return refreshing;
  });

  const broadcastControl = (tab: PortholeTab) => {
    for (const viewer of tab.viewers)
      viewer.push({
        _tag: "control",
        canOperate: viewer.canOperate,
        controller:
          tab.control.controller === viewer.id
            ? "you"
            : tab.control.controller !== null
              ? "another-viewer"
              : tab.control.agentId !== null
                ? "agent"
                : "unclaimed",
        generation: tab.control.generation,
        dialog: null,
      });
  };

  const report = (tab: PortholeTab) => {
    if (tab.closed || !tab.url) return;
    const input = {
      threadId: tab.threadId,
      tabId: tab.tabId,
      serverControlled: true,
      navStatus: {
        _tag: tab.loading ? ("Loading" as const) : ("Success" as const),
        url: tab.url.slice(0, 2048),
        title: tab.title.slice(0, 512),
      },
      canGoBack: tab.canGoBack,
      canGoForward: tab.canGoForward,
    };
    const signature = JSON.stringify(input);
    if (signature === tab.lastReport) return;
    tab.lastReport = signature;
    runFork(manager.reportStatus(input).pipe(Effect.ignore));
  };

  const learn = (
    tab: PortholeTab,
    meta: {
      readonly url: string;
      readonly title?: string | undefined;
      readonly loading?: boolean | undefined;
      readonly canGoBack?: boolean | undefined;
      readonly canGoForward?: boolean | undefined;
      readonly viewport?: { readonly width: number; readonly height: number } | undefined;
    },
  ) => {
    tab.url = meta.url;
    if (meta.title !== undefined) tab.title = meta.title;
    if (meta.loading !== undefined) tab.loading = meta.loading;
    if (meta.canGoBack !== undefined) tab.canGoBack = meta.canGoBack;
    if (meta.canGoForward !== undefined) tab.canGoForward = meta.canGoForward;
    if (meta.viewport && meta.viewport.width > 0 && meta.viewport.height > 0)
      tab.viewport = meta.viewport;
    report(tab);
  };

  const acquireControl = (portholeTabId: string, automationOwner: string | null) => {
    const existing = sharedControls.get(portholeTabId);
    if (existing) {
      if (existing.control.agentId === null && automationOwner !== null) {
        existing.control.setAgentId(automationOwner);
      }
      return existing;
    }
    const entry: { readonly control: SessionControl; readonly tabs: Set<PortholeTab> } = {
      control: new SessionControl(automationOwner, () => {
        for (const attached of entry.tabs) broadcastControl(attached);
      }),
      tabs: new Set(),
    };
    sharedControls.set(portholeTabId, entry);
    return entry;
  };

  const ensure = (snapshot: PreviewSessionSnapshot, openedByAgent = false): PortholeTab | null => {
    if (!snapshot.external) return null;
    const existing = tabs.get(key(snapshot.threadId, snapshot.tabId));
    if (existing) return existing;
    const now = Date.now();
    const automationOwner = snapshot.automationOwner ?? null;
    const shared = acquireControl(snapshot.external.tabId, automationOwner);
    const tab: PortholeTab = {
      threadId: ThreadId.make(snapshot.threadId),
      tabId: snapshot.tabId,
      portholeTabId: snapshot.external.tabId,
      control: shared.control,
      automationOwner,
      openedByAgent,
      createdAt: now,
      usedAt: now,
      viewers: new Set(),
      actionTimeline: [],
      url: snapshot.navStatus._tag === "Idle" ? "" : snapshot.navStatus.url,
      title: snapshot.navStatus._tag === "Idle" ? "" : snapshot.navStatus.title,
      loading: false,
      canGoBack: snapshot.canGoBack,
      canGoForward: snapshot.canGoForward,
      viewport: null,
      lastReport: null,
      closed: false,
    };
    shared.tabs.add(tab);
    tabs.set(key(tab.threadId, tab.tabId), tab);
    return tab;
  };

  /** Forgets a tab whose session closed; its viewers' streams end with it. */
  const drop = (threadId: string, tabId: string) => {
    const tab = tabs.get(key(threadId, tabId));
    if (!tab) return;
    tabs.delete(key(threadId, tabId));
    tab.closed = true;
    for (const viewer of tab.viewers) viewer.push({ _tag: "gone" });
    const shared = sharedControls.get(tab.portholeTabId);
    if (shared) {
      shared.tabs.delete(tab);
      if (shared.tabs.size === 0) {
        sharedControls.delete(tab.portholeTabId);
        void shared.control.close().catch(() => undefined);
      } else if (shared.control.agentId === tab.automationOwner) {
        const nextOwner =
          [...shared.tabs].find((remaining) => remaining.automationOwner !== null)
            ?.automationOwner ?? null;
        shared.control.setAgentId(nextOwner);
      }
    }
  };

  /** Firefox closed the tab or stopped sharing it: every T3 attachment ends without closing anything there. */
  const gone = (tab: PortholeTab) => {
    if (tab.closed) return;
    const affected = [...(sharedControls.get(tab.portholeTabId)?.tabs ?? [tab])];
    for (const attached of affected) {
      runFork(
        manager.close({ threadId: attached.threadId, tabId: attached.tabId }).pipe(Effect.ignore),
      );
      drop(attached.threadId, attached.tabId);
    }
  };

  const get = (threadId: string, tabId: string) => tabs.get(key(threadId, tabId));

  const find = Effect.fn("ServerBrowserPorthole.find")(function* (threadId: string, tabId: string) {
    const existing = get(threadId, tabId);
    if (existing) return existing;
    const { sessions } = yield* manager.list({ threadId: ThreadId.make(threadId) });
    const snapshot = sessions.find((session) => session.tabId === tabId);
    return snapshot && isPortholeSnapshot(snapshot) ? ensure(snapshot) : null;
  });

  const threadTabs = (threadId: string) =>
    [...tabs.values()].filter((tab) => tab.threadId === threadId);

  const latest = (threadId: string, agentSessionId: string | undefined) => {
    const list = threadTabs(threadId);
    return (
      list
        .filter((tab) => tab.control.agentId === agentSessionId)
        .sort((left, right) => right.createdAt - left.createdAt)[0] ??
      list.sort(
        (left, right) =>
          Number(right.viewers.size > 0) - Number(left.viewers.size > 0) ||
          right.usedAt - left.usedAt,
      )[0]
    );
  };

  const owner = (tab: PortholeTab) =>
    tab.control.controller !== null
      ? ("human" as const)
      : tab.control.agentId !== null
        ? ("agent" as const)
        : ("unclaimed" as const);

  const statusTabs = (threadId: string, agentSessionId: string | undefined) =>
    threadTabs(threadId).map((tab) => ({
      tabId: tab.tabId,
      url: tab.url || null,
      owner: owner(tab),
      ownedByCaller: tab.control.agentId === agentSessionId,
      visible: tab.viewers.size > 0,
      profileId: PORTHOLE_BROWSER_PROFILE_ID,
    }));

  /** The Porthole profile for `preview_status`, while a Firefox window is shared to open tabs in. */
  const profiles = status.pipe(
    Effect.timeoutOrElse({
      duration: PROFILE_STATUS_WAIT,
      orElse: () => Effect.succeed(cachedStatus?.status ?? null),
    }),
    Effect.map((current) =>
      current?.connected && current.sharedWindows > 0 ? [PORTHOLE_PROFILE] : [],
    ),
  );

  const listExternalTabs = Effect.fn("ServerBrowserPorthole.listExternalTabs")(function* () {
    const current = yield* porthole.status.pipe(Effect.result);
    if (current._tag === "Failure") {
      return current.failure.code === "unavailable"
        ? ({
            available: false,
            connected: false,
            sharedWindows: 0,
            tabs: [],
          } satisfies PreviewListExternalTabsResult)
        : {
            available: true,
            connected: false,
            sharedWindows: 0,
            statusMessage: current.failure.message,
            tabs: [],
          };
    }
    cachedStatus = { at: Date.now(), status: current.success };
    const base = {
      available: true,
      connected: current.success.connected,
      sharedWindows: current.success.sharedWindows,
      ...(current.success.reason ? { statusMessage: current.success.reason } : {}),
      ...(current.success.machineSelf ? { machineSelf: current.success.machineSelf } : {}),
    };
    if (!current.success.connected || current.success.sharedWindows === 0) {
      if (!current.success.connected) unconfirmedDrains.clear();
      return { ...base, tabs: [] };
    }
    const listed = yield* porthole.tabs.pipe(Effect.result);
    if (listed._tag === "Failure")
      return { ...base, statusMessage: listed.failure.message, tabs: [] };
    return {
      ...base,
      sharedWindows: listed.success.sharedWindows,
      tabs: listed.success.tabs
        .filter((tab) => !unconfirmedDrains.has(tab.tabId))
        .map((tab) => ({
          provider: "porthole" as const,
          tabId: tab.tabId,
          windowId: tab.windowId,
          url: tab.url,
          title: tab.title ?? "",
          ...(tab.owner ? { owner: tab.owner } : {}),
          ...(tab.viewport ? { viewport: tab.viewport } : {}),
        })),
    } satisfies PreviewListExternalTabsResult;
  });

  /** Attaches a shared tab, or opens one in a shared window, as a streamed server tab. */
  const open = Effect.fn("ServerBrowserPorthole.open")(function* (
    input: Omit<PreviewOpenInput, "external"> & {
      readonly external: { readonly tabId?: string | undefined };
      readonly automationOwner?: string;
    },
  ) {
    const session = sessionFor(input.threadId);
    const openedByAgent = input.automationOwner !== undefined && input.external.tabId === undefined;
    const current = (yield* status) ?? undefined;

    const findExistingInThread = Effect.fn("ServerBrowserPorthole.findExistingInThread")(function* (
      portholeTabId: string,
    ) {
      const existing = threadTabs(input.threadId).find(
        (candidate) => candidate.portholeTabId === portholeTabId && !candidate.closed,
      );
      const { sessions } = yield* manager.list({ threadId: input.threadId });
      if (existing) {
        const snapshot = sessions.find((session) => session.tabId === existing.tabId);
        if (snapshot) return { snapshot, tab: existing };
      }
      const persisted = sessions.find(
        (session) => isPortholeSnapshot(session) && session.external?.tabId === portholeTabId,
      );
      if (persisted) {
        const tab = ensure(persisted);
        if (tab) return { snapshot: persisted, tab };
      }
      return null;
    });

    /** Caller holds `attachLock` so explicit attaches and new-tab opens deduplicate at publication. */
    const publishSession = Effect.fn("ServerBrowserPorthole.publishSession")(function* (
      meta: PortholeBrowser.PortholeMeta,
      onPublished?: () => void,
    ) {
      const existing = yield* findExistingInThread(meta.tabId);
      if (existing) {
        onPublished?.();
        if (openedByAgent) existing.tab.openedByAgent = true;
        if (input.automationOwner !== undefined && existing.tab.automationOwner === null) {
          existing.tab.automationOwner = input.automationOwner;
          if (existing.tab.control.agentId === null) {
            existing.tab.control.setAgentId(input.automationOwner);
          }
        }
        learn(existing.tab, meta);
        return existing;
      }
      const url = /^https?:/i.test(meta.url) ? meta.url : undefined;
      let tab: PortholeTab | null = null;
      const snapshot = yield* manager.open({
        threadId: input.threadId,
        ...(url ? { url } : {}),
        runtime: "server",
        ...(input.automationOwner === undefined ? {} : { automationOwner: input.automationOwner }),
        ...(input.reveal === undefined ? {} : { reveal: input.reveal }),
        external: {
          provider: "porthole",
          tabId: meta.tabId,
          ...(meta.windowId ? { windowId: meta.windowId } : {}),
          ...(current?.machineSelf ? { machineLabel: current.machineSelf } : {}),
        },
        beforePublish: (published) => {
          onPublished?.();
          tab = ensure(published, openedByAgent);
        },
      });
      if (tab) learn(tab, meta);
      return { snapshot, tab: tab as PortholeTab | null };
    });

    if (input.external.tabId !== undefined) {
      const portholeTabId = input.external.tabId;
      // Serialize lookup + attach so concurrent attaches in the same thread reuse one session.
      return yield* attachLock.withPermits(1)(
        Effect.gen(function* () {
          const existing = yield* findExistingInThread(portholeTabId);
          if (existing) return existing;
          // Keep blocked until a confirmed Firefox disconnect clears unconfirmedDrains.
          if (unconfirmedDrains.has(portholeTabId)) {
            return yield* toExternalError(
              new PortholeBrowser.PortholeBrowserError({
                rpc: "tabs",
                code: "execution_error",
                description: "Previous viewer stream on this Firefox tab did not confirm teardown.",
              }),
            );
          }
          const meta = yield* porthole.tabs.pipe(
            Effect.flatMap((listed) => {
              const found = listed.tabs.find((candidate) => candidate.tabId === portholeTabId);
              if (!found) {
                return Effect.fail(
                  new PortholeBrowser.PortholeBrowserError({
                    rpc: "tabs",
                    code: "tab_not_found",
                  }),
                );
              }
              return Effect.succeed({
                tabId: found.tabId,
                url: found.url,
                title: found.title ?? "",
                loading: false,
                windowId: found.windowId,
                viewport: found.viewport,
              });
            }),
            Effect.mapError(toExternalError),
          );
          return yield* publishSession(meta);
        }),
      );
    }

    // Acquire openLock in an interruptible region so cancellation never leaks a permit;
    // outer onExit guarantees cleanup of any blank tab that wasn't published.
    let createdTabId: string | null = null;
    let published = false;
    return yield* Effect.gen(function* () {
      const blank = yield* openLock.withPermits(1)(
        Effect.gen(function* () {
          const beforeMine = yield* porthole
            .ownTabs({ session })
            .pipe(Effect.orElseSucceed(() => null));
          const { sessions } = yield* manager.list({ threadId: input.threadId });
          // Only reconcile orphans on timeout/EOF when we have a valid pre-open baseline.
          const knownIds =
            beforeMine && beforeMine.connected
              ? new Set<string>([
                  ...beforeMine.tabs.map((candidate) => candidate.tabId),
                  ...threadTabs(input.threadId).map((candidate) => candidate.portholeTabId),
                  ...sessions
                    .filter(isPortholeSnapshot)
                    .map((candidate) => candidate.external!.tabId),
                  ...pendingBlankIds,
                ])
              : null;
          return yield* Effect.uninterruptible(
            porthole.open({}, { session }).pipe(
              Effect.tap((opened) =>
                Effect.sync(() => {
                  createdTabId = opened.tabId;
                  pendingBlankIds.add(opened.tabId);
                }),
              ),
              Effect.tapError((error) =>
                knownIds !== null && (error.code === "timeout" || error.code === "protocol")
                  ? porthole.ownTabs({ session }).pipe(
                      Effect.flatMap((listed) =>
                        Effect.forEach(
                          listed.tabs.filter((candidate) => !knownIds.has(candidate.tabId)),
                          (orphan) =>
                            porthole
                              .close({ tabId: orphan.tabId, force: false }, { session })
                              .pipe(Effect.ignore),
                          { discard: true },
                        ),
                      ),
                      Effect.ignore,
                    )
                  : Effect.void,
              ),
              Effect.mapError(toExternalError),
            ),
          );
        }),
      );
      const meta = input.url
        ? yield* porthole
            .navigate(
              {
                tabId: blank.tabId,
                url: input.url,
                readiness: "load",
                timeoutMs: OPEN_NAVIGATE_TIMEOUT_MS,
              },
              { session },
            )
            .pipe(
              Effect.map((navigated) => ({
                ...navigated,
                ...(navigated.windowId === undefined && blank.windowId !== undefined
                  ? { windowId: blank.windowId }
                  : {}),
              })),
              Effect.mapError(toExternalError),
            )
        : blank;
      return yield* attachLock.withPermits(1)(
        publishSession(meta, () => {
          published = true;
        }),
      );
    }).pipe(
      Effect.onExit(() => {
        const tabId = createdTabId;
        if (tabId === null) return Effect.void;
        const clear = Effect.sync(() => pendingBlankIds.delete(tabId));
        return published
          ? clear
          : porthole
              .close({ tabId, force: false }, { session })
              .pipe(Effect.ignore, Effect.ensuring(clear));
      }),
    );
  });

  const beforeClose = (snapshots: ReadonlyArray<PreviewSessionSnapshot>, closeExternal: boolean) =>
    Effect.forEach(
      snapshots.filter(isPortholeSnapshot),
      (snapshot) =>
        closeExternal
          ? porthole
              .close(
                { tabId: snapshot.external!.tabId },
                { session: sessionFor(snapshot.threadId) },
              )
              .pipe(
                Effect.asVoid,
                Effect.catchIf(
                  (error) => error.code === "tab_not_found",
                  () => Effect.void,
                ),
                Effect.mapError(toExternalError),
              )
          : Effect.void,
      { discard: true },
    );

  const pushTo =
    (output: Queue.Queue<ServerBrowserViewerOutput>) => (next: ServerBrowserViewerOutput) => {
      if (Queue.offerUnsafe(output, next)) return;
      // Porthole sends the next frame only after an ack, so a dropped frame must still release it.
      if (next._tag === "frame") return runFork(next.ack);
      // State a stalled viewer cannot miss replaces its backlog of frames.
      const dropped = runSyncExit(Queue.clear(output));
      if (dropped._tag === "Success")
        for (const item of dropped.value) {
          if (item._tag === "frame") runFork(item.ack);
          else if (item._tag === "control" || item._tag === "viewport") continue;
          else Queue.offerUnsafe(output, item);
        }
      Queue.offerUnsafe(output, next);
    };

  const attachViewer = Effect.fn("ServerBrowserPorthole.attachViewer")(function* (
    tab: PortholeTab,
    input: {
      readonly maxWidth: number;
      readonly maxHeight: number;
      readonly quality: number;
      readonly canOperate: boolean;
    },
  ): Effect.fn.Return<ServerBrowserViewer, PortholeBrowser.PortholeBrowserError, Scope.Scope> {
    if (unconfirmedDrains.has(tab.portholeTabId)) {
      return yield* new PortholeBrowser.PortholeBrowserError({
        rpc: "stream",
        code: "execution_error",
        description: "Previous viewer stream on this Firefox tab did not confirm teardown.",
      });
    }
    const stream = yield* porthole.stream({
      tabId: tab.portholeTabId,
      quality: Math.min(100, Math.max(1, Math.round(input.quality))),
      maxWidth: input.maxWidth,
      maxHeight: input.maxHeight,
    });
    const output = yield* Queue.make<ServerBrowserViewerOutput>({
      capacity: VIEWER_OUTPUT_LIMIT,
      strategy: "dropping",
    });
    const viewer: PortholeViewer = {
      id: NodeCrypto.randomUUID(),
      canOperate: input.canOperate,
      push: pushTo(output),
    };
    const pressedButtons = new Map<string, { readonly x: number; readonly y: number }>();
    const pressedKeys = new Map<string, { readonly key: string; readonly code: string }>();
    const barriers: Array<() => void> = [];
    let streamEnded = false;
    const resolveBarriers = () => {
      streamEnded = true;
      while (barriers.length > 0) barriers.shift()?.();
    };
    /** Releases held inputs and waits for Porthole's FIFO input queue to drain before handoff. */
    const releaseAndDrain = async () => {
      if (!streamEnded) {
        for (const { key: k, code } of pressedKeys.values()) {
          await runPromise(stream.send({ type: "key", action: "up", key: k, code, modifiers: 0 }));
        }
        pressedKeys.clear();
        for (const [button, point] of pressedButtons) {
          await runPromise(
            stream.send({
              type: "mouse",
              action: "up",
              x: point.x,
              y: point.y,
              button,
              buttons: 0,
              clickCount: 1,
              modifiers: 0,
            }),
          );
        }
        pressedButtons.clear();
      } else {
        pressedKeys.clear();
        pressedButtons.clear();
      }
      const drained = streamEnded
        ? false
        : await runPromise(
            Effect.callback<boolean>((resume) => {
              if (streamEnded) {
                resume(Effect.succeed(false));
                return;
              }
              let settled = false;
              const resolve = (ok: boolean) => {
                if (settled) return;
                settled = true;
                const index = barriers.indexOf(onProbe);
                if (index >= 0) barriers.splice(index, 1);
                resume(Effect.succeed(ok));
              };
              const onProbe = () => resolve(!streamEnded);
              barriers.push(onProbe);
              // Sentinel probe (-1, -1) traverses Porthole's single FIFO input worker behind all queued input.
              runSyncExit(stream.send({ type: "probe", x: -1, y: -1 }));
              return Effect.sync(() => {
                settled = true;
                const index = barriers.indexOf(onProbe);
                if (index >= 0) barriers.splice(index, 1);
              });
            }).pipe(
              Effect.timeoutOrElse({
                duration: Duration.millis(RELEASE_DRAIN_TIMEOUT_MS),
                orElse: () => Effect.succeed(false),
              }),
            ),
          );
      // Half-close and require peer EOF; if unconfirmed, block reattach for this tab until Firefox closes it.
      if (!drained && !tab.closed) {
        const peerConfirmed = streamEnded
          ? stream.peerEnded()
          : await runPromise(stream.close(PEER_CLOSE_TIMEOUT_MS));
        if (!peerConfirmed && !tab.closed) {
          unconfirmedDrains.add(tab.portholeTabId);
          gone(tab);
        }
      }
    };
    let activeDrain: Promise<void> | null = null;
    const drainOnce = () => {
      activeDrain ??= releaseAndDrain().finally(() => {
        activeDrain = null;
      });
      return activeDrain;
    };

    const ack = stream.send({ type: "ack" });
    yield* stream.messages.pipe(
      Stream.runForEach((message) =>
        Effect.sync(() => {
          switch (message.type) {
            case "meta":
              learn(tab, message);
              viewer.push({ _tag: "viewport", ...message.viewport });
              return;
            case "frame":
              viewer.push({ _tag: "frame", data: message.data, ack });
              return;
            case "probe":
              if (message.x === -1 && message.y === -1) {
                barriers.shift()?.();
                return;
              }
              viewer.push({
                _tag: "probe",
                x: message.x,
                y: message.y,
                editable: message.editable,
              });
              return;
            case "gone":
              resolveBarriers();
              if (message.reason === "disconnected") {
                viewer.push({ _tag: "reconnect" });
                return;
              }
              viewer.push({ _tag: "gone" });
              gone(tab);
              return;
          }
        }),
      ),
      Effect.ensuring(Effect.sync(resolveBarriers)),
      Effect.forkScoped,
    );
    // Registered after the stream reader so LIFO scope teardown drains Porthole before closing it.
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        if (!tab.closed) tab.viewers.add(viewer);
      }),
      () =>
        Effect.promise(async () => {
          await tab.control.disconnect(viewer.id, drainOnce).catch(() => undefined);
          await activeDrain?.catch(() => undefined);
          tab.viewers.delete(viewer);
          broadcastControl(tab);
        }),
    );
    if (input.canOperate && tab.control.agentId === null && tab.control.controller === null) {
      yield* Effect.promise(() => tab.control.take(viewer.id).catch(() => undefined));
    }
    broadcastControl(tab);
    if (tab.viewport) viewer.push({ _tag: "viewport", ...tab.viewport });
    return {
      output,
      // Porthole streams Firefox's own frames and takes no pause or size cap, so both are no-ops.
      setPaused: () => Effect.void,
      setFrameCap: () => Effect.void,
      input: (raw: unknown) =>
        Effect.promise(async () => {
          if (!viewer.canOperate || typeof raw !== "object" || raw === null) return;
          const message = raw as Record<string, unknown>;
          try {
            if (message.type === "takeControl") {
              const taking = tab.control.take(viewer.id);
              broadcastControl(tab);
              await taking;
            } else if (message.type === "releaseControl") {
              const releasing = tab.control.release(viewer.id, drainOnce);
              broadcastControl(tab);
              await releasing;
            } else if (typeof message.type === "string" && FORWARDED_INPUT.has(message.type)) {
              if (message.type === "probe" && message.x === -1 && message.y === -1) return;
              await tab.control.human(viewer.id, async () => {
                if (
                  message.type === "mouse" &&
                  (message.button === "left" ||
                    message.button === "middle" ||
                    message.button === "right")
                ) {
                  if (message.action === "down") {
                    pressedButtons.set(message.button, {
                      x: typeof message.x === "number" ? message.x : 0,
                      y: typeof message.y === "number" ? message.y : 0,
                    });
                  } else if (message.action === "up") {
                    pressedButtons.delete(message.button);
                  }
                } else if (message.type === "key" && typeof message.key === "string") {
                  const code = typeof message.code === "string" ? message.code : "";
                  const id = code || message.key;
                  if (message.action === "down") pressedKeys.set(id, { key: message.key, code });
                  else if (message.action === "up") pressedKeys.delete(id);
                }
                await runPromise(stream.send(message as PortholeBrowser.PortholeStreamInput));
              });
              tab.usedAt = Date.now();
            }
          } catch {
            broadcastControl(tab);
          }
        }),
    } satisfies ServerBrowserViewer;
  });

  const recordAction = <A>(tab: PortholeTab, action: string, run: () => Promise<A>) => {
    const event: {
      -readonly [K in keyof PreviewAutomationActionEvent]: PreviewAutomationActionEvent[K];
    } = {
      id: NodeCrypto.randomUUID(),
      action,
      status: "running",
      startedAt: new Date().toISOString(),
    };
    tab.actionTimeline.push(event);
    if (tab.actionTimeline.length > ACTION_TIMELINE_LIMIT) tab.actionTimeline.shift();
    return run().then(
      (result) => {
        event.status = "succeeded";
        event.completedAt = new Date().toISOString();
        return result;
      },
      (cause: unknown) => {
        event.status = "failed";
        event.completedAt = new Date().toISOString();
        event.error = cause instanceof Error ? cause.message.split("\n")[0] : String(cause);
        throw cause;
      },
    );
  };

  const call = <A>(effect: Effect.Effect<A, PortholeBrowser.PortholeBrowserError>) =>
    runPromise(effect.pipe(Effect.mapError(toOperationError)));

  /** The URL a navigation target means in Firefox: a machine link reaches the environment's port. */
  const resolveUrl = async (input: PreviewAutomationNavigateInput) => {
    if (input.url !== undefined) return normalizePreviewUrl(input.url);
    const target = input.target!;
    if (target.kind === "url") return normalizePreviewUrl(target.url);
    const machine = (await runPromise(status))?.machineSelf;
    const path = target.path ?? "";
    const host = machine ? `${machine}.localhost` : "localhost";
    return `${target.protocol ?? "http"}://${host}:${target.port}${path.startsWith("/") || path === "" ? path : `/${path}`}`;
  };

  const pointer = (
    tab: PortholeTab,
    input: { readonly x?: number | undefined; readonly y?: number | undefined },
  ) => {
    if (input.x === undefined || input.y === undefined) return;
    for (const viewer of tab.viewers)
      viewer.push({
        _tag: "pointer",
        phase: "click",
        x: input.x,
        y: input.y,
        sequence: Date.now(),
      });
  };

  /** Re-reads the tab's place, which a click or the person may have changed since the last report. */
  const refresh = async (tab: PortholeTab) => {
    const listed = await runPromise(
      porthole.tabs.pipe(
        Effect.timeoutOrElse({ duration: STATUS_REFRESH, orElse: () => Effect.succeed(null) }),
        Effect.orElseSucceed(() => null),
      ),
    );
    if (!listed) return;
    const found = listed.tabs.find((candidate) => candidate.tabId === tab.portholeTabId);
    if (!found) {
      if (listed.connected) gone(tab);
      return;
    }
    learn(tab, {
      url: found.url,
      ...(found.title === undefined ? {} : { title: found.title }),
      viewport: found.viewport,
    });
  };

  const tabStatus = async (
    tab: PortholeTab,
    agentSessionId: string | undefined,
  ): Promise<PreviewAutomationStatus> => {
    await refresh(tab);
    if (tab.closed)
      throw new ServerBrowserOperationError({
        tag: "PreviewAutomationTabNotFoundError",
        message: "This Firefox tab is no longer open or shared.",
      });
    return {
      available: true,
      visible: tab.viewers.size > 0,
      tabId: tab.tabId,
      url: tab.url || null,
      title: tab.title || null,
      loading: tab.loading,
      control: {
        owner: owner(tab),
        ownedByCaller: tab.control.agentId === agentSessionId,
        generation: tab.control.generation,
      },
      dialog: null,
      ...(tab.viewport ? { viewport: tab.viewport } : {}),
    };
  };

  const unsupported = (operation: string): never => {
    throw new ServerBrowserOperationError({
      tag: "PreviewAutomationExecutionError",
      message: `Firefox tabs shared through Porthole do not support ${operation}. Open a tab with the default profile for that.`,
    });
  };

  const target = (input: {
    readonly locator?: string | undefined;
    readonly selector?: string | undefined;
  }) => parsePortholeTarget(input);

  const execute = async (
    tab: PortholeTab,
    request: PreviewAutomationRequest,
    deadlineMs: number,
  ): Promise<unknown> => {
    const tabId = tab.portholeTabId;
    const session = { session: sessionFor(tab.threadId) };
    const remainingMs = () => Math.max(1, Math.floor(deadlineMs - performance.now()));
    const input = request.input;
    switch (request.operation) {
      case "status":
        return tabStatus(tab, request.agentSessionId);
      case "navigate": {
        const navigateInput = input as PreviewAutomationNavigateInput;
        const url = await resolveUrl(navigateInput);
        const meta = await recordAction(tab, "navigate", () =>
          call(
            porthole.navigate(
              {
                tabId,
                url,
                readiness: navigateInput.readiness ?? "load",
                timeoutMs: navigateInput.timeoutMs ?? remainingMs(),
              },
              session,
            ),
          ),
        );
        learn(tab, meta);
        return tabStatus(tab, request.agentSessionId);
      }
      case "snapshot": {
        const snapshotInput = (input ?? {}) as PreviewAutomationSnapshotInput;
        const pixels = snapshotInput.pixelsRequired !== false;
        const snapshot = await call(
          porthole.snapshot(
            {
              tabId,
              includeImage: pixels,
              ...(snapshotInput.fullScreenshot ? { fullScreenshot: true } : {}),
            },
            session,
          ),
        );
        learn(tab, {
          url: snapshot.url,
          title: snapshot.title,
          loading: snapshot.loading,
          viewport: snapshot.viewport,
        });
        const shot = snapshot.screenshot;
        return {
          url: snapshot.url,
          title: snapshot.title,
          loading: snapshot.loading,
          visibleText: snapshot.visibleText,
          accessibilityTree: portholeAccessibilityTree(snapshot.lines),
          consoleEntries: [],
          networkEntries: [],
          actionTimeline: [...tab.actionTimeline],
          screenshot:
            pixels && shot
              ? {
                  mimeType: "image/png" as const,
                  data: shot.data,
                  width: shot.width,
                  height: shot.height,
                }
              : {
                  width: shot?.width ?? snapshot.viewport.width,
                  height: shot?.height ?? snapshot.viewport.height,
                },
        };
      }
      case "click": {
        const click = input as PreviewAutomationClickInput;
        pointer(tab, click);
        await recordAction(tab, "click", () =>
          call(
            porthole.act(
              {
                tabId,
                action: "click",
                timeoutMs: click.timeoutMs ?? remainingMs(),
                ...withPoint(click),
                ...(click.button ? { button: click.button } : {}),
                ...(click.clickCount ? { clickCount: click.clickCount } : {}),
              },
              session,
            ),
          ),
        );
        return undefined;
      }
      case "hover": {
        const hover = input as PreviewAutomationHoverInput;
        pointer(tab, hover);
        await recordAction(tab, "hover", () =>
          call(
            porthole.act(
              {
                tabId,
                action: "hover",
                timeoutMs: hover.timeoutMs ?? remainingMs(),
                ...withPoint(hover),
              },
              session,
            ),
          ),
        );
        return undefined;
      }
      case "type": {
        const typed = input as PreviewAutomationTypeInput;
        const typeTarget = target(typed);
        // Filling needs a target; without one, typing goes to the focused element.
        const action = typed.clear && typeTarget ? "fill" : "type";
        await recordAction(tab, "type", () =>
          call(
            porthole.act(
              {
                tabId,
                action,
                text: typed.text,
                timeoutMs: typed.timeoutMs ?? remainingMs(),
                ...(typed.clear && action === "type" ? { clear: true } : {}),
                ...(typeTarget ? { target: typeTarget } : {}),
              },
              session,
            ),
          ),
        );
        return undefined;
      }
      case "press": {
        const press = input as PreviewAutomationPressInput;
        await recordAction(tab, "press", () =>
          call(
            porthole.act(
              {
                tabId,
                action: "press",
                key: press.key,
                ...(press.modifiers?.length ? { modifiers: press.modifiers } : {}),
              },
              session,
            ),
          ),
        );
        return undefined;
      }
      case "select": {
        const select = input as PreviewAutomationSelectInput;
        const result = await recordAction(tab, "select", () =>
          call(
            porthole.act(
              {
                tabId,
                action: "select",
                values: select.values,
                target: target(select)!,
                timeoutMs: select.timeoutMs ?? remainingMs(),
              },
              session,
            ),
          ),
        );
        return { selected: result.selected ?? [] };
      }
      case "scroll": {
        const scroll = input as PreviewAutomationScrollInput;
        const scrollTarget = target(scroll);
        await recordAction(tab, "scroll", () =>
          call(
            porthole.act(
              {
                tabId,
                action: "scroll",
                deltaX: scroll.deltaX ?? 0,
                deltaY: scroll.deltaY ?? 0,
                ...(scrollTarget ? { target: scrollTarget } : {}),
              },
              session,
            ),
          ),
        );
        return undefined;
      }
      case "drag": {
        const drag = input as PreviewAutomationDragInput;
        await recordAction(tab, "drag", () =>
          call(
            porthole.act(
              {
                tabId,
                action: "drag",
                source: parsePortholeTarget({ locator: drag.source })!,
                to: parsePortholeTarget({ locator: drag.target })!,
                timeoutMs: drag.timeoutMs ?? remainingMs(),
              },
              session,
            ),
          ),
        );
        return undefined;
      }
      case "upload": {
        const upload = input as PreviewAutomationUploadInput;
        const uploadTarget = target(upload);
        if (!uploadTarget)
          throw new ServerBrowserOperationError({
            tag: "PreviewAutomationExecutionError",
            message: "Firefox tabs need the file input's locator to upload files.",
          });
        await recordAction(tab, "upload", () =>
          call(
            porthole.act(
              {
                tabId,
                action: "upload",
                paths: upload.paths,
                target: uploadTarget,
                timeoutMs: upload.timeoutMs ?? remainingMs(),
              },
              session,
            ),
          ),
        );
        return undefined;
      }
      case "evaluate": {
        const evaluate = input as PreviewAutomationEvaluateInput;
        const result = await call(
          porthole.evaluate(
            {
              tabId,
              expression: evaluate.expression,
              ...(evaluate.awaitPromise === undefined
                ? {}
                : { awaitPromise: evaluate.awaitPromise }),
            },
            session,
          ),
        );
        if (result.truncated)
          throw new ServerBrowserOperationError({
            tag: "PreviewAutomationResultTooLargeError",
            message: `Evaluation result is ${result.bytes ?? "over"} bytes; the limit is ${EVALUATE_MAX_BYTES}.`,
            detail: { maximumBytes: EVALUATE_MAX_BYTES },
          });
        return result.value ?? null;
      }
      case "waitFor": {
        const wait = input as PreviewAutomationWaitForInput;
        const waitTarget = target(wait);
        const result = await call(
          porthole.waitFor(
            {
              tabId,
              ...(waitTarget ? { target: waitTarget } : {}),
              ...(wait.text ? { text: wait.text } : {}),
              ...(wait.urlIncludes ? { urlIncludes: wait.urlIncludes } : {}),
              timeoutMs: wait.timeoutMs ?? Math.min(remainingMs(), 15_000),
            },
            session,
          ),
        );
        learn(tab, { url: result.url, title: result.title });
        return { url: result.url, title: result.title };
      }
      default:
        return unsupported(request.operation);
    }
  };

  /** Runs an agent's operation on a Firefox tab, with the same ownership rules as Chromium tabs. */
  const run = async (
    tab: PortholeTab,
    request: PreviewAutomationRequest,
    deadlineMs: number,
  ): Promise<unknown> => {
    tab.usedAt = Date.now();
    if (UNSUPPORTED.has(request.operation)) return unsupported(request.operation);
    const agentSessionId = request.agentSessionId;
    if (!agentSessionId)
      throw new BrowserControlInterrupted({
        message: "The agent session is missing. Reconnect the provider.",
      });
    if (!READ_OPERATIONS.has(request.operation) && !tab.control.agentMayAct(agentSessionId))
      throw new BrowserControlInterrupted({
        message:
          "This tab belongs to another agent session. You can read it, but open your own tab to act.",
        reason: "agentMismatch",
      });
    if (request.operation === "close") {
      if (tab.control.agentId === null)
        throw new BrowserControlInterrupted({
          message: "This tab has no agent owner. Ask the user to close it in the browser panel.",
          reason: "unclaimedTab",
        });
      if (tab.control.controller !== null)
        throw new BrowserControlInterrupted({
          message: "A human controls this tab.",
          reason: "humanControl",
        });
      await tab.control.agent(
        agentSessionId,
        () =>
          runPromise(
            manager
              .close({
                threadId: tab.threadId,
                tabId: tab.tabId,
                closeExternal: tab.openedByAgent,
              })
              .pipe(
                Effect.mapError(
                  (error) =>
                    new ServerBrowserOperationError({
                      tag: "PreviewAutomationExecutionError",
                      message: error.message,
                    }),
                ),
              ),
          ),
        deadlineMs,
      );
      return {};
    }
    if (READ_OPERATIONS.has(request.operation) && !tab.control.agentCanActNow(agentSessionId))
      return tab.control.observe(() => execute(tab, request, deadlineMs));
    return tab.control.agent(agentSessionId, () => execute(tab, request, deadlineMs), deadlineMs);
  };

  /** `preview_open` for a Firefox tab: reuse one, or open one in a shared window. */
  const agentOpen = async (
    request: PreviewAutomationRequest & { readonly agentSessionId: string },
    existing: PortholeTab | undefined,
    deadlineMs: number,
  ) => {
    const open = request.input as PreviewAutomationOpenInput;
    const url = open.url === undefined ? undefined : normalizePreviewUrl(open.url);
    let tab = existing;
    if (!tab) {
      const opened = await runPromise(
        openTab({
          threadId: ThreadId.make(request.threadId),
          ...(url ? { url } : {}),
          reveal: false,
          automationOwner: request.agentSessionId,
          external: {},
        }),
      );
      tab = opened.tab ?? undefined;
      if (!tab)
        throw new ServerBrowserOperationError({
          tag: "PreviewAutomationExecutionError",
          message: "Porthole opened the Firefox tab, but T3 Code lost it.",
        });
    } else if (url) {
      await run(tab, { ...request, operation: "navigate", input: { url } }, deadlineMs);
    }
    const reveal = open.open ?? open.show;
    if (reveal !== false)
      await runPromise(
        manager.requestReveal({ threadId: tab.threadId, tabId: tab.tabId, force: reveal === true }),
      );
    return tabStatus(tab, request.agentSessionId);
  };

  const openTab = (input: Parameters<typeof open>[0]) =>
    open(input).pipe(
      Effect.mapError(
        (error) =>
          new ServerBrowserOperationError({
            tag: "PreviewAutomationExecutionError",
            message: error.message,
          }),
      ),
    );

  return {
    get,
    find,
    ensure,
    drop,
    gone,
    latest,
    statusTabs,
    profiles,
    listExternalTabs,
    open,
    beforeClose,
    attachViewer,
    run,
    agentOpen,
    ownedCount: (threadId: string, agentSessionId: string | undefined) =>
      threadTabs(threadId).filter((tab) => tab.control.agentId === agentSessionId).length,
    liveTabs: () =>
      [...tabs.values()].map((tab) => ({
        threadId: tab.threadId,
        tabId: tab.tabId,
        visible: tab.viewers.size > 0,
      })),
    markUsed: (threadId: string, agentSessionId: string | undefined, tabId: string | undefined) => {
      for (const tab of threadTabs(threadId))
        if (tab.control.agentId === agentSessionId || tab.tabId === tabId) tab.usedAt = Date.now();
    },
  };
});

const withPoint = (input: {
  readonly locator?: string | undefined;
  readonly selector?: string | undefined;
  readonly x?: number | undefined;
  readonly y?: number | undefined;
}) => {
  const target = parsePortholeTarget(input);
  if (target) return { target };
  return input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y } : {};
};
