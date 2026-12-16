import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import * as PortholeBrowser from "./PortholeBrowser.ts";
import { layerAt, makeMockPorthole, missingSocketPath, ok } from "./PortholeBrowser.testkit.ts";

const withPorthole = <A, E>(
  body: (
    porthole: PortholeBrowser.PortholeBrowser["Service"],
    mock: Effect.Success<typeof makeMockPorthole>,
  ) => Effect.Effect<A, E, import("effect/Scope").Scope>,
) =>
  Effect.gen(function* () {
    const mock = yield* makeMockPorthole;
    const porthole = yield* PortholeBrowser.PortholeBrowser.pipe(
      Effect.provide(layerAt(mock.path)),
    );
    return yield* body(porthole, mock);
  }).pipe(Effect.scoped);

it.effect("reports Porthole unavailable when its socket is missing", () =>
  Effect.gen(function* () {
    const porthole = yield* PortholeBrowser.PortholeBrowser.pipe(
      Effect.provide(layerAt(missingSocketPath())),
    );
    const error = yield* porthole.status.pipe(Effect.flip);
    expect(error).toMatchObject({
      _tag: "PortholeBrowserError",
      rpc: "status",
      code: "unavailable",
    });
  }),
);

it.effect("sends structured calls with the T3 session and decodes Porthole's replies", () =>
  withPorthole((porthole, mock) =>
    Effect.gen(function* () {
      mock.replies.set("open", (params) =>
        ok({ tabId: "t4", windowId: "w1", url: params.url, title: "Docs", loading: false }),
      );
      const opened = yield* porthole.open({ url: "https://example.com/" }, { session: "t3:abc" });
      expect(opened).toMatchObject({ tabId: "t4", windowId: "w1", title: "Docs" });
      expect(mock.requests.at(-1)).toEqual({
        rpc: "open",
        params: { url: "https://example.com/", session: "t3:abc" },
      });

      mock.replies.set("act", () => ok({ ok: true }));
      yield* porthole.act({
        tabId: "t4",
        action: "drag",
        source: { ref: 2 },
        to: { selector: "#drop" },
      });
      expect(mock.requests.at(-1)).toEqual({
        rpc: "act",
        params: { tabId: "t4", action: "drag", sourceRef: 2, targetSelector: "#drop" },
      });
      yield* porthole.act({ tabId: "t4", action: "fill", text: "hi", target: { ref: 7 } });
      expect(mock.requests.at(-1)?.params).toEqual({
        tabId: "t4",
        action: "fill",
        text: "hi",
        ref: 7,
      });
    }),
  ),
);

it.effect("keeps Porthole's error code and explanation", () =>
  withPorthole((porthole, mock) =>
    Effect.gen(function* () {
      mock.replies.set("snapshot", () => ({
        ok: false,
        error: "no Firefox window is shared with agents right now",
        code: "no_access",
      }));
      const error = yield* porthole
        .snapshot({ tabId: "t1", includeImage: false })
        .pipe(Effect.flip);
      expect(error).toMatchObject({ code: "no_access" });
      expect(error.message).toBe("no Firefox window is shared with agents right now");
    }),
  ),
);

it.effect("streams decoded frames and forwards input until Porthole says the tab is gone", () =>
  withPorthole((porthole, mock) =>
    Effect.gen(function* () {
      const stream = yield* porthole.stream({
        tabId: "t1",
        quality: 60,
        maxWidth: 800,
        maxHeight: 600,
      });
      const server = yield* Queue.take(mock.streams);
      expect(server.params).toEqual({ tabId: "t1", quality: 60, maxWidth: 800, maxHeight: 600 });
      const meta = {
        type: "meta",
        tabId: "t1",
        url: "https://example.com/",
        title: "Example",
        loading: false,
        canGoBack: true,
        canGoForward: false,
        viewport: { width: 1024, height: 768 },
      };
      server.send(meta);
      server.send({
        type: "frame",
        mimeType: "image/jpeg",
        data: Buffer.from("jpeg").toString("base64"),
      });
      server.send({ type: "probe", x: 3, y: 4, editable: true });
      server.send({ type: "gone", reason: "closed" });
      const messages = yield* Stream.runCollect(stream.messages);
      expect(messages.map((message) => message.type)).toEqual([
        "meta",
        "meta",
        "frame",
        "probe",
        "gone",
      ]);
      expect(messages[1]).toMatchObject({ url: "https://example.com/", canGoBack: true });
      const frame = messages[2] as Extract<
        PortholeBrowser.PortholeStreamMessage,
        { type: "frame" }
      >;
      expect(Buffer.from(frame.data).toString()).toBe("jpeg");
      expect(messages[4]).toEqual({ type: "gone", reason: "closed" });

      yield* stream.send({ type: "ack" });
      yield* stream.send({ type: "mouse", action: "down", x: 1, y: 2, button: "left" });
      expect(yield* Queue.take(server.inputs)).toEqual({ type: "ack" });
      expect(yield* Queue.take(server.inputs)).toMatchObject({ type: "mouse", action: "down" });
    }),
  ),
);

it.effect("a stream that closes without saying why ends as disconnected", () =>
  withPorthole((porthole, mock) =>
    Effect.gen(function* () {
      const stream = yield* porthole.stream({
        tabId: "t1",
        quality: 70,
        maxWidth: 0,
        maxHeight: 0,
      });
      const server = yield* Queue.take(mock.streams);
      server.send({ type: "probe", x: 0, y: 0, editable: false });
      server.close();
      const messages = yield* Stream.runCollect(stream.messages);
      expect(messages.at(-1)).toEqual({ type: "gone", reason: "disconnected" });
    }),
  ),
);

it.effect("a stream Porthole refuses fails with its reason", () =>
  withPorthole((porthole, mock) =>
    Effect.gen(function* () {
      mock.streamFailure = { ok: false, error: "unknown tab", code: "tab_not_found" };
      const error = yield* porthole
        .stream({ tabId: "missing", quality: 70, maxWidth: 0, maxHeight: 0 })
        .pipe(Effect.flip);
      expect(error).toMatchObject({ rpc: "stream", code: "tab_not_found" });
    }),
  ),
);

it.live("stream.close half-closes, waits for peer teardown, and returns false on timeout", () =>
  withPorthole((porthole, mock) =>
    Effect.gen(function* () {
      mock.holdStreamClose = true;
      const stream1 = yield* porthole.stream({
        tabId: "t1",
        quality: 70,
        maxWidth: 0,
        maxHeight: 0,
      });
      const server1 = yield* Queue.take(mock.streams);
      let closed1 = false;
      const closeFiber1 = yield* Effect.forkChild(
        stream1.close(1_000).pipe(Effect.tap(() => Effect.sync(() => (closed1 = true)))),
      );
      yield* Effect.promise(() => server1.clientEnded);
      yield* Effect.yieldNow;
      expect(closed1).toBe(false);
      server1.close();
      expect(yield* Fiber.join(closeFiber1)).toBe(true);

      const stream2 = yield* porthole.stream({
        tabId: "t1",
        quality: 70,
        maxWidth: 0,
        maxHeight: 0,
      });
      const server2 = yield* Queue.take(mock.streams);
      expect(yield* stream2.close(50)).toBe(false);
      server2.close();
    }),
  ),
);
