import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  PreviewAutomationSnapshot,
  PreviewAutomationStatus,
} from "@t3tools/contracts/previewAutomation";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Broker from "../mcp/PreviewAutomationBroker.ts";
import * as DesktopChannel from "./DesktopBrowserChannel.ts";
import * as Manager from "./Manager.ts";
import * as PreviewAgentActivity from "./PreviewAgentActivity.ts";
import * as PreviewBrowser from "./PreviewBrowser.ts";
import {
  layerAt,
  makeMockPorthole,
  missingSocketPath,
  ok,
  type MockPorthole,
} from "./PortholeBrowser.testkit.ts";
import * as ServerBrowser from "./ServerBrowser.ts";
import * as ServerBrowserPorthole from "./ServerBrowserPorthole.ts";

const threadId = ThreadId.make("porthole-thread");
const scope = {
  environmentId: EnvironmentId.make("porthole-environment"),
  thread: {
    threadId,
    providerSessionId: "agent-a",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  requestNamespace: "porthole-test",
  capabilities: new Set(["preview"] as const),
  issuedAt: 1,
};

const layerFor = (socketPath: string) =>
  ServerBrowser.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Broker.layer,
        Manager.layer,
        layerAt(socketPath),
        Layer.succeed(ServerEnvironment.ServerEnvironment, {
          getEnvironmentId: Effect.succeed(scope.environmentId),
          getDescriptor: Effect.die("unused descriptor"),
        }),
        Layer.succeed(PreviewBrowser.PreviewBrowser, {
          executable: Effect.die("Firefox tabs never launch Chromium"),
          installed: Effect.die("Firefox tabs never launch Chromium"),
        }),
        Layer.succeed(DesktopChannel.DesktopBrowserChannel, {
          available: false,
          awaitAttached: () => Effect.succeed(false),
          detached: Stream.empty,
          attached: Stream.empty,
          isAttached: () => Effect.succeed(false),
          isShown: () => false,
          isRecording: () => false,
          awaitShown: () => Effect.succeed(false),
          loadFailure: () => undefined,
          endpoint: () => Effect.die("no desktop"),
          pointer: () => Effect.void,
          viewerSize: () => Effect.void,
          turn: () => Effect.void,
        }),
        PreviewAgentActivity.layer,
      ).pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-porthole-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );

const SHARED_TAB = {
  tabId: "t1",
  windowId: "w1",
  url: "https://app.test/home",
  title: "Home",
  current: false,
  viewport: { width: 1200, height: 900 },
};

const withBrowser = <A, E>(
  body: (
    mock: MockPorthole,
  ) => Effect.Effect<
    A,
    E,
    | ServerBrowser.ServerBrowser
    | Manager.PreviewManager
    | Broker.PreviewAutomationBroker
    | Scope.Scope
  >,
) =>
  Effect.gen(function* () {
    const mock = yield* makeMockPorthole;
    mock.replies.set("status", () =>
      ok({ connected: true, sharedWindows: 1, machineSelf: "lattice" }),
    );
    // Porthole lists the tab its `open` reply names, t9, beside the shared one.
    mock.replies.set("tabs", () =>
      ok({
        connected: true,
        sharedWindows: 1,
        tabs: [SHARED_TAB, { ...SHARED_TAB, tabId: "t9", url: "about:blank", title: "" }],
      }),
    );
    mock.replies.set("open", (params) =>
      ok({
        tabId: "t9",
        windowId: "w1",
        url: params.url ?? "about:blank",
        title: "",
        loading: false,
      }),
    );
    mock.replies.set("close", (params) => ok({ tabId: params.tabId, closed: true }));
    return yield* Effect.gen(function* () {
      yield* ServerBrowser.ServerBrowser;
      // The browser registers with the broker on a forked fiber.
      yield* Effect.yieldNow;
      return yield* body(mock);
    }).pipe(Effect.provide(layerFor(mock.path)));
  }).pipe(Effect.scoped);

const attachShared = Effect.gen(function* () {
  const browser = yield* ServerBrowser.ServerBrowser;
  return yield* browser.open({ threadId, external: { provider: "porthole", tabId: "t1" } });
});

const viewerInput = (tabId: string) => ({
  threadId,
  tabId,
  canOperate: true,
  maxWidth: 800,
  maxHeight: 600,
  quality: 60,
});

const nextOutput = <Tag extends ServerBrowser.ServerBrowserViewerOutput["_tag"]>(
  viewer: ServerBrowser.ServerBrowserViewer,
  tag: Tag,
): Effect.Effect<Extract<ServerBrowser.ServerBrowserViewerOutput, { _tag: Tag }>> =>
  Queue.take(viewer.output).pipe(
    Effect.flatMap((output) =>
      output._tag === tag
        ? Effect.succeed(output as Extract<ServerBrowser.ServerBrowserViewerOutput, { _tag: Tag }>)
        : nextOutput(viewer, tag),
    ),
  );

const invoke = <A = void>(operation: string, input: unknown, tabId?: string) =>
  Effect.flatMap(Broker.PreviewAutomationBroker, (broker) =>
    broker.invoke<A>({
      scope,
      operation: operation as never,
      input,
      ...(tabId === undefined ? {} : { tabId: tabId as never }),
    }),
  );

it.effect("lists shared Firefox tabs, and nothing where Porthole does not run", () =>
  Effect.gen(function* () {
    const absent = yield* Effect.gen(function* () {
      return yield* (yield* ServerBrowser.ServerBrowser).listExternalTabs;
    }).pipe(Effect.provide(layerFor(missingSocketPath())), Effect.scoped);
    expect(absent).toEqual({ available: false, connected: false, sharedWindows: 0, tabs: [] });

    yield* withBrowser((mock) =>
      Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        expect(yield* browser.listExternalTabs).toEqual({
          available: true,
          connected: true,
          sharedWindows: 1,
          machineSelf: "lattice",
          tabs: [
            {
              provider: "porthole",
              tabId: "t1",
              windowId: "w1",
              url: "https://app.test/home",
              title: "Home",
              viewport: { width: 1200, height: 900 },
            },
            expect.objectContaining({ tabId: "t9" }),
          ],
        });
        mock.replies.set("status", () => ok({ connected: true, sharedWindows: 0 }));
        expect(yield* browser.listExternalTabs).toEqual({
          available: true,
          connected: true,
          sharedWindows: 0,
          tabs: [],
        });
      }),
    );
  }),
);

it.effect("streams an attached Firefox tab and forwards the controlling viewer's input", () =>
  withBrowser((mock) =>
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const manager = yield* Manager.PreviewManager;
      const events = yield* manager.subscribeEvents;
      const snapshot = yield* attachShared;
      expect(snapshot).toMatchObject({
        runtime: "server",
        headless: true,
        external: { provider: "porthole", tabId: "t1", windowId: "w1", machineLabel: "lattice" },
      });

      const viewer = yield* browser.attachViewer(viewerInput(snapshot.tabId));
      const stream = yield* Queue.take(mock.streams);
      expect(stream.params).toEqual({ tabId: "t1", quality: 60, maxWidth: 800, maxHeight: 600 });
      expect(yield* nextOutput(viewer, "control")).toMatchObject({ controller: "you" });

      stream.send({
        type: "meta",
        tabId: "t1",
        url: "https://app.test/next",
        title: "Next",
        loading: false,
        canGoBack: true,
        canGoForward: false,
        viewport: { width: 1000, height: 700 },
      });
      // The first sizes come from the tab listing and the stream's opening meta.
      yield* nextOutput(viewer, "viewport").pipe(
        Effect.repeat({ until: (output) => output.width === 1000 && output.height === 700 }),
      );
      const navigated = yield* PubSub.take(events).pipe(
        Effect.repeat({
          until: (event) =>
            event.type === "navigated" &&
            event.snapshot.navStatus._tag === "Success" &&
            event.snapshot.navStatus.url === "https://app.test/next",
        }),
      );
      expect(navigated).toMatchObject({
        snapshot: { navStatus: { title: "Next" }, canGoBack: true },
      });

      stream.send({
        type: "frame",
        mimeType: "image/jpeg",
        data: Buffer.from("jpg").toString("base64"),
      });
      const frame = yield* nextOutput(viewer, "frame");
      expect(Buffer.from(frame.data).toString()).toBe("jpg");
      yield* frame.ack;
      expect(yield* Queue.take(stream.inputs)).toEqual({ type: "ack" });

      const forwarded = [
        { type: "mouse", action: "down", x: 10, y: 20, button: "left", buttons: 1, clickCount: 1 },
        { type: "wheel", x: 10, y: 20, deltaX: 0, deltaY: 120 },
        { type: "key", action: "down", key: "a", code: "KeyA", text: "a" },
        { type: "text", text: "hello" },
        { type: "navigate", url: "https://app.test/other" },
        { type: "history", delta: -1 },
        { type: "reload" },
        { type: "probe", x: 5, y: 6 },
      ];
      // Firefox keeps its own window size, so size changes never reach it.
      yield* viewer.input({ type: "resize", width: 640, height: 480 });
      for (const message of forwarded) {
        yield* viewer.input(message);
        expect(yield* Queue.take(stream.inputs)).toEqual(message);
      }
      stream.send({ type: "probe", x: 5, y: 6, editable: true });
      expect(yield* nextOutput(viewer, "probe")).toEqual({
        _tag: "probe",
        x: 5,
        y: 6,
        editable: true,
      });

      // Firefox closing the tab ends the T3 tab without asking Porthole to close anything.
      stream.send({ type: "gone", reason: "closed" });
      yield* nextOutput(viewer, "gone");
      yield* PubSub.take(events).pipe(Effect.repeat({ until: (event) => event.type === "closed" }));
      expect((yield* manager.list({ threadId })).sessions).toEqual([]);
      expect(mock.requests.some((request) => request.rpc === "close")).toBe(false);
    }),
  ),
);

it.effect("closing detaches a Firefox tab unless asked to close it in Firefox too", () =>
  withBrowser((mock) =>
    Effect.gen(function* () {
      const manager = yield* Manager.PreviewManager;
      const detached = yield* attachShared;
      yield* manager.close({ threadId, tabId: detached.tabId });
      expect(mock.requests.some((request) => request.rpc === "close")).toBe(false);

      const closed = yield* attachShared;
      yield* manager.close({ threadId, tabId: closed.tabId, closeExternal: true });
      expect(mock.requests.filter((request) => request.rpc === "close")).toEqual([
        {
          rpc: "close",
          params: { tabId: "t1", force: true, session: `t3:${threadId}` },
        },
      ]);
      expect((yield* manager.list({ threadId })).sessions).toEqual([]);
    }),
  ),
);

it.effect("agents open, drive, and close Firefox tabs through the preview tools", () =>
  withBrowser((mock) =>
    Effect.gen(function* () {
      const status = yield* invoke<PreviewAutomationStatus>("status", {});
      expect(status.profiles).toContainEqual({ id: "porthole", name: "Firefox (Porthole)" });

      const opened = yield* invoke<PreviewAutomationStatus>("open", {
        profileId: "porthole",
        open: false,
      });
      expect(mock.requests.find((request) => request.rpc === "open")?.params).toEqual({
        session: `t3:${threadId}`,
      });
      const tabId = opened.tabId!;
      expect(opened.tabs).toContainEqual(
        expect.objectContaining({ tabId, profileId: "porthole", ownedByCaller: true }),
      );

      mock.replies.set("navigate", (params) =>
        ok({ tabId: "t9", url: params.url, title: "App", loading: false }),
      );
      mock.replies.set("tabs", () =>
        ok({
          connected: true,
          sharedWindows: 1,
          tabs: [
            { ...SHARED_TAB, tabId: "t9", url: "http://lattice.localhost:5173/app", title: "App" },
          ],
        }),
      );
      const navigated = yield* invoke<PreviewAutomationStatus>(
        "navigate",
        { target: { kind: "environment-port", port: 5173, path: "app" } },
        tabId,
      );
      expect(mock.requests.find((request) => request.rpc === "navigate")?.params).toMatchObject({
        tabId: "t9",
        url: "http://lattice.localhost:5173/app",
        readiness: "load",
      });
      expect(navigated).toMatchObject({ tabId, url: "http://lattice.localhost:5173/app" });

      mock.replies.set("snapshot", () =>
        ok({
          url: "http://lattice.localhost:5173/app",
          title: "App",
          loading: false,
          visibleText: "Save",
          lines: ['@e0 button "Save"', '@e1 input:text "Name" value="x"'],
          elements: [],
          viewport: { width: 1000, height: 700 },
        }),
      );
      const snapshot = yield* invoke<PreviewAutomationSnapshot>(
        "snapshot",
        { pixelsRequired: false },
        tabId,
      );
      expect(snapshot.accessibilityTree).toBe(
        '- button "Save" [ref=e0]\n- input:text "Name" value="x" [ref=e1]',
      );
      expect(snapshot.screenshot).toEqual({ width: 1000, height: 700 });
      expect(mock.requests.at(-1)?.params).toMatchObject({ includeImage: false });

      mock.replies.set("act", (params) =>
        ok(params.action === "select" ? { ok: true, selected: ["b"] } : { ok: true }),
      );
      const acts: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
        ["click", { locator: "aria-ref=e0" }, { action: "click", ref: 0 }],
        ["hover", { x: 4, y: 5 }, { action: "hover", x: 4, y: 5 }],
        [
          "type",
          { locator: "@e1", text: "hi", clear: true },
          { action: "fill", ref: 1, text: "hi" },
        ],
        ["type", { text: "more" }, { action: "type", text: "more" }],
        [
          "press",
          { key: "Enter", modifiers: ["Shift"] },
          { action: "press", key: "Enter", modifiers: ["Shift"] },
        ],
        [
          "select",
          { selector: "#pick", values: ["b"] },
          { action: "select", selector: "#pick", values: ["b"] },
        ],
        ["scroll", { deltaY: 300 }, { action: "scroll", deltaX: 0, deltaY: 300 }],
        [
          "drag",
          { source: "aria-ref=e0", target: "css=#drop" },
          { action: "drag", sourceRef: 0, targetSelector: "#drop" },
        ],
        [
          "upload",
          { locator: "e1", paths: ["/tmp/a.txt"] },
          { action: "upload", ref: 1, paths: ["/tmp/a.txt"] },
        ],
      ];
      for (const [operation, input, params] of acts) {
        yield* invoke(operation, input, tabId);
        expect(
          mock.requests.filter((request) => request.rpc === "act").at(-1)?.params,
        ).toMatchObject({
          tabId: "t9",
          ...params,
        });
      }
      expect(yield* invoke("select", { locator: "e1", values: ["b"] }, tabId)).toEqual({
        selected: ["b"],
      });

      mock.replies.set("evaluate", () => ok({ value: { answer: 42 } }));
      expect(yield* invoke("evaluate", { expression: "({answer: 42})" }, tabId)).toEqual({
        answer: 42,
      });
      mock.replies.set("evaluate", () => ok({ value: null, truncated: true, bytes: 70_000 }));
      expect(
        yield* invoke("evaluate", { expression: "big" }, tabId).pipe(Effect.flip),
      ).toMatchObject({ _tag: "PreviewAutomationResultTooLargeError" });

      mock.replies.set("waitFor", () =>
        ok({ ok: true, url: "http://lattice.localhost:5173/app", title: "App" }),
      );
      yield* invoke("waitFor", { locator: "aria-ref=e0", text: "Save", timeoutMs: 2000 }, tabId);
      expect(mock.requests.at(-1)).toEqual({
        rpc: "waitFor",
        params: { tabId: "t9", ref: 0, text: "Save", timeoutMs: 2000, session: `t3:${threadId}` },
      });

      expect(yield* invoke("resize", { mode: "fill" }, tabId).pipe(Effect.flip)).toMatchObject({
        _tag: "PreviewAutomationExecutionError",
      });

      // The agent opened this tab in Firefox, so closing it closes it there.
      yield* invoke("close", {}, tabId);
      expect(mock.requests.filter((request) => request.rpc === "close").at(-1)?.params).toEqual({
        tabId: "t9",
        force: true,
        session: `t3:${threadId}`,
      });
    }),
  ),
);

it.effect("a person taking control of a Firefox tab holds off the agent until released", () =>
  withBrowser((mock) =>
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const opened = yield* invoke<PreviewAutomationStatus>("open", {
        profileId: "porthole",
        open: false,
      });
      const tabId = opened.tabId!;
      mock.replies.set("act", () => ok({ ok: true }));

      const viewer = yield* browser.attachViewer(viewerInput(tabId));
      yield* Queue.take(mock.streams);
      expect(yield* nextOutput(viewer, "control")).toMatchObject({ controller: "agent" });
      yield* viewer.input({ type: "takeControl" });
      expect(yield* nextOutput(viewer, "control")).toMatchObject({ controller: "you" });

      expect(yield* invoke("click", { locator: "e0" }, tabId).pipe(Effect.flip)).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "humanControl",
      });
      expect(mock.requests.some((request) => request.rpc === "act")).toBe(false);

      yield* viewer.input({ type: "releaseControl" });
      yield* invoke("click", { locator: "e0" }, tabId);
      expect(mock.requests.filter((request) => request.rpc === "act")).toHaveLength(1);
    }),
  ),
);

it.effect(
  "re-attaching a Firefox tab reuses it in the same thread and shares control across threads",
  () =>
    withBrowser((mock) =>
      Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const opened = yield* invoke<PreviewAutomationStatus>("open", {
          profileId: "porthole",
          open: false,
        });
        const agentTabId = opened.tabId!;
        mock.replies.set("tabs", () =>
          ok({
            connected: true,
            sharedWindows: 1,
            tabs: [
              {
                tabId: "t9",
                windowId: "w1",
                url: "about:blank",
                title: "",
                viewport: { width: 1200, height: 900 },
              },
            ],
          }),
        );
        mock.replies.set("act", () => ok({ ok: true }));

        // Same thread: re-attaching t9 reuses the agent's existing attachment.
        const sameThread = yield* browser.open({
          threadId,
          external: { provider: "porthole", tabId: "t9" },
        });
        expect(sameThread.tabId).toBe(agentTabId);

        // Another thread: attaching t9 shares the same SessionControl, so taking control blocks the agent.
        const otherThreadId = ThreadId.make("porthole-thread-2");
        const other = yield* browser.open({
          threadId: otherThreadId,
          external: { provider: "porthole", tabId: "t9" },
        });
        const viewer = yield* browser.attachViewer({
          threadId: otherThreadId,
          tabId: other.tabId,
          maxWidth: 1200,
          maxHeight: 900,
          quality: 75,
          canOperate: true,
        });
        yield* Queue.take(mock.streams);
        expect(yield* nextOutput(viewer, "control")).toMatchObject({ controller: "agent" });
        yield* viewer.input({ type: "takeControl" });
        expect(yield* nextOutput(viewer, "control")).toMatchObject({ controller: "you" });
        expect(
          yield* invoke("click", { locator: "e0" }, agentTabId).pipe(Effect.flip),
        ).toMatchObject({
          _tag: "PreviewAutomationControlInterruptedError",
          reason: "humanControl",
        });
      }),
    ),
);

it.effect(
  "releasing control releases held keys and buttons and drains Porthole input before the agent acts",
  () =>
    withBrowser((mock) =>
      Effect.gen(function* () {
        mock.autoReplyBarrierProbes = false;
        const browser = yield* ServerBrowser.ServerBrowser;
        const opened = yield* invoke<PreviewAutomationStatus>("open", {
          profileId: "porthole",
          open: false,
        });
        const tabId = opened.tabId!;
        mock.replies.set("act", () => ok({ ok: true }));

        const viewer = yield* browser.attachViewer(viewerInput(tabId));
        const stream = yield* Queue.take(mock.streams);
        yield* viewer.input({ type: "takeControl" });
        yield* viewer.input({
          type: "mouse",
          action: "down",
          x: 10,
          y: 20,
          button: "left",
          buttons: 1,
          clickCount: 1,
          modifiers: 0,
        });
        yield* viewer.input({
          type: "key",
          action: "down",
          key: "Shift",
          code: "ShiftLeft",
          modifiers: 8,
        });
        yield* Queue.take(stream.inputs);
        yield* Queue.take(stream.inputs);

        const releaseFiber = yield* Effect.forkChild(viewer.input({ type: "releaseControl" }));
        // Held key and button are released, followed by the (-1, -1) drain barrier probe.
        const releasedInputs = [
          yield* Queue.take(stream.inputs),
          yield* Queue.take(stream.inputs),
          yield* Queue.take(stream.inputs),
        ];
        expect(releasedInputs[0]).toMatchObject({ type: "key", action: "up", key: "Shift" });
        expect(releasedInputs[1]).toMatchObject({ type: "mouse", action: "up", button: "left" });
        expect(releasedInputs[2]).toEqual({ type: "probe", x: -1, y: -1 });

        // Until Porthole answers the barrier probe, the agent waits behind the drain barrier.
        const clickFiber = yield* Effect.forkChild(invoke("click", { locator: "e0" }, tabId));
        yield* Effect.yieldNow;
        expect(mock.requests.filter((request) => request.rpc === "act")).toHaveLength(0);

        stream.send({ type: "probe", x: -1, y: -1, editable: false });
        yield* Fiber.await(releaseFiber);
        yield* Fiber.join(clickFiber);
        expect(mock.requests.filter((request) => request.rpc === "act")).toHaveLength(1);
      }),
    ),
);

it.effect(
  "concurrent attaches deduplicate, viewer disconnect drains Porthole, and EOF/detach stay scoped",
  () =>
    withBrowser((mock) =>
      Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const manager = yield* Manager.PreviewManager;
        const broker = yield* Broker.PreviewAutomationBroker;

        // S1: concurrent attaches in the same thread serialize and share one T3 attachment.
        const tabsGate = Promise.withResolvers<void>();
        mock.replies.set("tabs", async () => {
          await tabsGate.promise;
          return ok({
            connected: true,
            sharedWindows: 1,
            tabs: [SHARED_TAB, { ...SHARED_TAB, tabId: "t9", url: "about:blank", title: "" }],
          });
        });
        const firstAttach = yield* Effect.forkChild(
          browser.open({ threadId, external: { provider: "porthole", tabId: "t1" } }),
        );
        const secondAttach = yield* Effect.forkChild(
          browser.open({ threadId, external: { provider: "porthole", tabId: "t1" } }),
        );
        yield* Effect.yieldNow;
        tabsGate.resolve();
        const [a, b] = yield* Effect.all([Fiber.join(firstAttach), Fiber.join(secondAttach)]);
        expect(a.tabId).toBe(b.tabId);
        expect((yield* manager.list({ threadId })).sessions).toHaveLength(1);

        // S9: one viewer's Porthole socket EOF reconnects only that viewer, keeping other threads alive.
        mock.replies.set("tabs", () =>
          ok({
            connected: true,
            sharedWindows: 1,
            tabs: [SHARED_TAB, { ...SHARED_TAB, tabId: "t9", url: "about:blank", title: "" }],
          }),
        );
        const otherThreadId = ThreadId.make("porthole-thread-eof");
        const otherAttached = yield* browser.open({
          threadId: otherThreadId,
          external: { provider: "porthole", tabId: "t1" },
        });
        const viewer1 = yield* browser.attachViewer(viewerInput(a.tabId));
        const stream1 = yield* Queue.take(mock.streams);
        const viewer2 = yield* browser.attachViewer({
          ...viewerInput(otherAttached.tabId),
          threadId: otherThreadId,
        });
        const stream2 = yield* Queue.take(mock.streams);
        stream1.close();
        expect(yield* nextOutput(viewer1, "reconnect")).toEqual({ _tag: "reconnect" });
        expect((yield* manager.list({ threadId: otherThreadId })).sessions).toHaveLength(1);
        stream2.send({
          type: "frame",
          mimeType: "image/jpeg",
          data: Buffer.from("alive").toString("base64"),
        });
        expect(Buffer.from((yield* nextOutput(viewer2, "frame")).data).toString()).toBe("alive");

        // Clean up t1 attachments before S2/S10 checks.
        yield* manager.close({ threadId, tabId: a.tabId });
        yield* manager.close({ threadId: otherThreadId, tabId: otherAttached.tabId });

        // S2: viewer disconnect drains held inputs + barrier probe before the stream closes.
        mock.autoReplyBarrierProbes = false;
        mock.replies.set("act", () => ok({ ok: true }));
        const opened = yield* invoke<PreviewAutomationStatus>("open", {
          profileId: "porthole",
          open: false,
        });
        const agentTabId = opened.tabId!;
        const viewerScope = yield* Scope.make();
        const scopedViewer = yield* browser
          .attachViewer(viewerInput(agentTabId))
          .pipe(Scope.provide(viewerScope));
        const scopedStream = yield* Queue.take(mock.streams);
        yield* scopedViewer.input({ type: "takeControl" });
        yield* scopedViewer.input({
          type: "key",
          action: "down",
          key: "Control",
          code: "ControlLeft",
          modifiers: 2,
        });
        yield* Queue.take(scopedStream.inputs);

        const closeFiber = yield* Effect.forkChild(Scope.close(viewerScope, Exit.void));
        expect(yield* Queue.take(scopedStream.inputs)).toMatchObject({
          type: "key",
          action: "up",
          key: "Control",
        });
        expect(yield* Queue.take(scopedStream.inputs)).toEqual({ type: "probe", x: -1, y: -1 });
        const queuedAct = yield* Effect.forkChild(invoke("click", { locator: "e0" }, agentTabId));
        yield* Effect.yieldNow;
        expect(mock.requests.filter((request) => request.rpc === "act")).toHaveLength(0);
        scopedStream.send({ type: "probe", x: -1, y: -1, editable: false });
        yield* Fiber.await(closeFiber);
        yield* Fiber.join(queuedAct);
        expect(mock.requests.filter((request) => request.rpc === "act")).toHaveLength(1);
        mock.autoReplyBarrierProbes = true;

        // S10: detaching thread A's agent attachment clears shared ownership so thread B's agent can act.
        const threadB = ThreadId.make("porthole-thread-b");
        const scopeB = {
          ...scope,
          thread: { ...scope.thread, threadId: threadB, providerSessionId: "agent-b" },
        };
        const attachedB = yield* browser.open({
          threadId: threadB,
          external: { provider: "porthole", tabId: "t9" },
        });
        expect(
          yield* broker
            .invoke<void>({
              scope: scopeB,
              operation: "click",
              input: { locator: "e0" },
              tabId: attachedB.tabId as never,
            })
            .pipe(Effect.flip),
        ).toMatchObject({
          _tag: "PreviewAutomationControlInterruptedError",
          reason: "agentMismatch",
        });
        yield* manager.close({ threadId, tabId: agentTabId });
        yield* broker.invoke({
          scope: scopeB,
          operation: "click",
          input: { locator: "e0" },
          tabId: attachedB.tabId as never,
        });
        expect(mock.requests.filter((request) => request.rpc === "act")).toHaveLength(2);
      }),
    ),
);

it.effect("interrupting a blank porthole open closes the created tab exactly once", () =>
  withBrowser((mock) =>
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const manager = yield* Manager.PreviewManager;
      const openStarted = Promise.withResolvers<void>();
      const openRelease = Promise.withResolvers<void>();
      mock.replies.set("open", async () => {
        openStarted.resolve();
        await openRelease.promise;
        return ok({ tabId: "t9", windowId: "w1", url: "about:blank", title: "", loading: false });
      });

      const fiber = yield* Effect.forkChild(
        browser.open({
          threadId,
          url: "https://example.test/",
          external: { provider: "porthole" },
        }),
      );
      yield* Effect.promise(() => openStarted.promise);
      const interruptFiber = yield* Effect.forkChild(Fiber.interrupt(fiber));
      yield* Effect.yieldNow;
      openRelease.resolve();
      yield* Fiber.await(interruptFiber);

      expect(mock.requests.filter((request) => request.rpc === "close")).toEqual([
        { rpc: "close", params: { tabId: "t9", session: `t3:${threadId}` } },
      ]);
      expect((yield* manager.list({ threadId })).sessions).toEqual([]);
    }),
  ),
);

it.effect("cancelling a caller waiting for openLock never opens a blank tab", () =>
  withBrowser((mock) =>
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const openStarted = Promise.withResolvers<void>();
      const openRelease = Promise.withResolvers<void>();
      mock.replies.set("open", async () => {
        openStarted.resolve();
        await openRelease.promise;
        return ok({ tabId: "t9", windowId: "w1", url: "about:blank", title: "", loading: false });
      });

      const first = yield* Effect.forkChild(
        browser.open({ threadId, external: { provider: "porthole" } }),
      );
      yield* Effect.promise(() => openStarted.promise);

      const second = yield* Effect.forkChild(
        browser.open({
          threadId: ThreadId.make("porthole-thread-waiter"),
          external: { provider: "porthole" },
        }),
      );
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(second);

      openRelease.resolve();
      yield* Fiber.join(first);
      expect(mock.requests.filter((request) => request.rpc === "open")).toHaveLength(1);
    }),
  ),
);

it.effect(
  "unconfirmed peer teardown closes the attachment and blocks reattach until closed in Firefox",
  () =>
    withBrowser((mock) =>
      Effect.gen(function* () {
        mock.autoReplyBarrierProbes = false;
        mock.holdStreamClose = true;
        const browser = yield* ServerBrowser.ServerBrowser;
        const manager = yield* Manager.PreviewManager;

        const attached = yield* browser.open({
          threadId,
          external: { provider: "porthole", tabId: "t1" },
        });
        const viewer = yield* browser.attachViewer(viewerInput(attached.tabId));
        const stream = yield* Queue.take(mock.streams);

        const releaseFiber = yield* Effect.forkChild(viewer.input({ type: "releaseControl" }));
        expect(yield* Queue.take(stream.inputs)).toEqual({ type: "probe", x: -1, y: -1 });
        yield* TestClock.adjust("12 seconds");
        yield* Effect.promise(() => stream.clientEnded);
        yield* TestClock.adjust("5 seconds");
        yield* Fiber.await(releaseFiber);

        // Attachment was dropped, and reattaching t1 is blocked while teardown remains unconfirmed.
        expect((yield* manager.list({ threadId })).sessions).toEqual([]);
        const blocked = yield* browser
          .open({ threadId, external: { provider: "porthole", tabId: "t1" } })
          .pipe(Effect.flip);
        expect(blocked._tag).toBe("PreviewExternalBrowserError");
        expect((yield* browser.listExternalTabs).tabs.some((tab) => tab.tabId === "t1")).toBe(
          false,
        );

        // Revoking/unsharing hides t1 from tabs but must NOT clear the block if re-shared.
        mock.replies.set("tabs", () =>
          ok({
            connected: true,
            sharedWindows: 1,
            tabs: [{ ...SHARED_TAB, tabId: "t9", url: "about:blank", title: "" }],
          }),
        );
        expect((yield* browser.listExternalTabs).tabs.map((tab) => tab.tabId)).toEqual(["t9"]);
        mock.replies.set("tabs", () =>
          ok({
            connected: true,
            sharedWindows: 1,
            tabs: [SHARED_TAB, { ...SHARED_TAB, tabId: "t9", url: "about:blank", title: "" }],
          }),
        );
        expect((yield* browser.listExternalTabs).tabs.some((tab) => tab.tabId === "t1")).toBe(
          false,
        );
        expect(
          (yield* browser
            .open({ threadId, external: { provider: "porthole", tabId: "t1" } })
            .pipe(Effect.flip))._tag,
        ).toBe("PreviewExternalBrowserError");

        // Only a confirmed Firefox disconnect clears the teardown block.
        mock.replies.set("status", () => ok({ connected: false, sharedWindows: 0 }));
        expect((yield* browser.listExternalTabs).connected).toBe(false);
        mock.replies.set("status", () =>
          ok({ connected: true, sharedWindows: 1, machineSelf: "lattice" }),
        );
        expect((yield* browser.listExternalTabs).tabs.some((tab) => tab.tabId === "t1")).toBe(true);
        stream.close();
      }),
    ),
);

it.effect(
  "new-tab open deduplicates against concurrent attach, reconciles ambiguous open timeout, and queues preview_close behind drain",
  () =>
    withBrowser((mock) =>
      Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const manager = yield* Manager.PreviewManager;

        // S1: new-tab open navigating t9 deduplicates if an explicit attach grabs t9 mid-navigation.
        const navStarted = Promise.withResolvers<void>();
        const navRelease = Promise.withResolvers<void>();
        mock.replies.set("navigate", async (params) => {
          navStarted.resolve();
          await navRelease.promise;
          return ok({
            tabId: "t9",
            windowId: "w1",
            url: params.url,
            title: "Ready",
            loading: false,
          });
        });
        const agentOpenFiber = yield* Effect.forkChild(
          invoke<PreviewAutomationStatus>("open", {
            profileId: "porthole",
            url: "https://app.test/raced",
            open: false,
          }),
        );
        yield* Effect.promise(() => navStarted.promise);
        const racedAttach = yield* browser.open({
          threadId,
          external: { provider: "porthole", tabId: "t9" },
        });
        navRelease.resolve();
        const agentOpened = yield* Fiber.join(agentOpenFiber);
        expect(agentOpened.tabId).toBe(racedAttach.tabId);
        expect((yield* manager.list({ threadId })).sessions).toHaveLength(1);

        // S11: preview_close waits behind an in-flight human release drain barrier probe.
        mock.autoReplyBarrierProbes = false;
        const viewer = yield* browser.attachViewer(viewerInput(racedAttach.tabId));
        const stream = yield* Queue.take(mock.streams);
        yield* viewer.input({ type: "takeControl" });
        const releaseFiber = yield* Effect.forkChild(viewer.input({ type: "releaseControl" }));
        expect(yield* Queue.take(stream.inputs)).toEqual({ type: "probe", x: -1, y: -1 });
        const closeFiber = yield* Effect.forkChild(invoke("close", {}, racedAttach.tabId));
        yield* Effect.yieldNow;
        expect(mock.requests.filter((request) => request.rpc === "close")).toHaveLength(0);
        stream.send({ type: "probe", x: -1, y: -1, editable: false });
        yield* Fiber.await(releaseFiber);
        yield* Fiber.join(closeFiber);
        expect(mock.requests.filter((request) => request.rpc === "close")).toHaveLength(1);
        mock.autoReplyBarrierProbes = true;

        // S5: an ambiguous open timeout reconciles via `tabs { mine: true }` (even with hashed `owner`) and closes without `force`.
        const mineCallsBefore = mock.requests.filter(
          (request) => request.rpc === "tabs" && request.params.mine === true,
        ).length;
        let openAttempted = false;
        mock.replies.set("open", () => {
          openAttempted = true;
          return { ok: false, error: "timed out", code: "timeout" };
        });
        mock.replies.set("tabs", (params) =>
          ok({
            connected: true,
            sharedWindows: 1,
            tabs:
              params.mine === true
                ? openAttempted
                  ? [
                      {
                        ...SHARED_TAB,
                        tabId: "t-orphan",
                        url: "about:blank",
                        title: "",
                        owner: "s-hashed99",
                      },
                    ]
                  : []
                : [SHARED_TAB],
          }),
        );
        const timeoutErr = yield* browser
          .open({ threadId, external: { provider: "porthole" } })
          .pipe(Effect.flip);
        expect(timeoutErr._tag).toBe("PreviewExternalBrowserError");
        expect(
          mock.requests.filter((request) => request.rpc === "tabs" && request.params.mine === true)
            .length - mineCallsBefore,
        ).toBe(2);
        expect(mock.requests.filter((request) => request.rpc === "close").at(-1)).toEqual({
          rpc: "close",
          params: { tabId: "t-orphan", session: `t3:${threadId}` },
        });

        // If pre-open `ownTabs` fails, ambiguous open timeout must NOT close older detached tabs.
        const closesBefore = mock.requests.filter((request) => request.rpc === "close").length;
        let mineChecks = 0;
        mock.replies.set("tabs", (params) => {
          if (params.mine === true) {
            mineChecks++;
            if (mineChecks === 1) {
              return { ok: false, error: "busy", code: "timeout" };
            }
            return ok({
              connected: true,
              sharedWindows: 1,
              tabs: [{ ...SHARED_TAB, tabId: "t-old", owner: "s-hashed99" }],
            });
          }
          return ok({ connected: true, sharedWindows: 1, tabs: [SHARED_TAB] });
        });
        expect(
          (yield* browser.open({ threadId, external: { provider: "porthole" } }).pipe(Effect.flip))
            ._tag,
        ).toBe("PreviewExternalBrowserError");
        expect(mock.requests.filter((request) => request.rpc === "close")).toHaveLength(
          closesBefore,
        );
      }),
    ),
);

it.effect("preview_status without tabId discovers a person-attached Firefox tab", () =>
  withBrowser(() =>
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const attached = yield* browser.open({
        threadId,
        external: { provider: "porthole", tabId: "t1" },
      });
      const status = yield* invoke<PreviewAutomationStatus>("status", {});
      expect(status.tabId).toBe(attached.tabId);
      expect(status.tabs).toEqual([
        expect.objectContaining({ tabId: attached.tabId, profileId: "porthole" }),
      ]);
    }),
  ),
);

it.effect(
  "close in Firefox preserves the attachment on failure and cleans up failed open navigation",
  () =>
    withBrowser((mock) =>
      Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const manager = yield* Manager.PreviewManager;

        // S5: opening a URL creates a blank tab first, then navigates; failed navigation closes it.
        mock.replies.set("navigate", () => ({
          ok: false,
          error: "navigation failed",
          code: "execution_error",
        }));
        const openFailure = yield* browser
          .open({
            threadId,
            url: "https://fail.test/",
            external: { provider: "porthole" },
          })
          .pipe(Effect.flip);
        expect(openFailure._tag).toBe("PreviewExternalBrowserError");
        expect(mock.requests.map((request) => request.rpc)).toEqual([
          "status",
          "tabs",
          "open",
          "navigate",
          "close",
        ]);

        // S4: closeExternal failure propagates and keeps the T3 attachment for retry.
        const attached = yield* browser.open({
          threadId,
          external: { provider: "porthole", tabId: "t1" },
        });
        mock.replies.set("close", () => ({
          ok: false,
          error: "firefox timed out",
          code: "timeout",
        }));
        const closeFailure = yield* manager
          .close({ threadId, tabId: attached.tabId, closeExternal: true })
          .pipe(Effect.flip);
        expect(closeFailure._tag).toBe("PreviewExternalBrowserError");
        expect(
          (yield* manager.list({ threadId })).sessions.map((session) => session.tabId),
        ).toContain(attached.tabId);

        // An already-closed tab counts as success.
        mock.replies.set("close", () => ({
          ok: false,
          error: "unknown tab",
          code: "tab_not_found",
        }));
        yield* manager.close({ threadId, tabId: attached.tabId, closeExternal: true });
        expect((yield* manager.list({ threadId })).sessions).toEqual([]);

        // S8: a user profile named "Firefox" is not shadowed by Porthole.
        expect(ServerBrowserPorthole.isPortholeProfile("porthole")).toBe(true);
        expect(ServerBrowserPorthole.isPortholeProfile("Firefox (Porthole)")).toBe(true);
        expect(ServerBrowserPorthole.isPortholeProfile("Firefox")).toBe(false);
      }),
    ),
);
