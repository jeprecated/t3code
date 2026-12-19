// @effect-diagnostics nodeBuiltinImport:off - A real Unix socket stands in for Porthole's browser service.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";

import * as PortholeBrowser from "./PortholeBrowser.ts";

export type MockReply =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: string; readonly code: string };

export interface MockStream {
  readonly params: Record<string, unknown>;
  /** What the client sent after opening the stream, such as acks and input. */
  readonly inputs: Queue.Queue<Record<string, unknown>>;
  readonly send: (message: unknown) => void;
  /** Drops the connection, as a daemon that went away would. */
  readonly close: () => void;
  readonly clientEnded: Promise<void>;
  readonly closed: Promise<void>;
}

export interface MockPorthole {
  readonly path: string;
  readonly requests: Array<{ readonly rpc: string; readonly params: Record<string, unknown> }>;
  /** Replies by rpc; a missing one answers an execution error. */
  readonly replies: Map<
    string,
    (params: Record<string, unknown>) => MockReply | Promise<MockReply>
  >;
  readonly streams: Queue.Queue<MockStream>;
  /** The first reply to the next stream, instead of starting it. */
  streamFailure: MockReply | null;
  /** What a stream starts with, as Porthole sends the tab's place before any frame. */
  streamMeta: Record<string, unknown>;
  /** Automatically answer drain barrier probes (-1, -1); tests can disable to hold a release. */
  autoReplyBarrierProbes: boolean;
  /** Keep the server side of a half-closed stream open until the test calls `stream.close()`. */
  holdStreamClose: boolean;
}

/** A Porthole browser service on a temporary Unix socket, closed with the scope. */
export const makeMockPorthole = Effect.acquireRelease(
  Effect.gen(function* () {
    const runSync = Effect.runSyncWith(yield* Effect.context<never>());
    const streams = yield* Queue.unbounded<MockStream>();
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ph-"));
    const path = NodePath.join(dir, "b.sock");
    const mock: MockPorthole = {
      path,
      requests: [],
      replies: new Map(),
      streams,
      streamFailure: null,
      streamMeta: {
        type: "meta",
        url: "https://app.test/home",
        title: "Home",
        loading: false,
        canGoBack: false,
        canGoForward: false,
        viewport: { width: 1200, height: 900 },
      },
      autoReplyBarrierProbes: true,
      holdStreamClose: false,
    };
    const sockets = new Set<NodeNet.Socket>();
    const server = NodeNet.createServer({ allowHalfOpen: true }, (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.setEncoding("utf8");
      let buffer = "";
      let stream: (MockStream & { readonly inputs: Queue.Queue<Record<string, unknown>> }) | null =
        null;
      const clientEnded = Promise.withResolvers<void>();
      socket.on("end", () => {
        clientEnded.resolve();
        if (!stream || !mock.holdStreamClose) socket.end();
      });
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
          const line = JSON.parse(buffer.slice(0, end)) as {
            rpc?: string;
            params?: Record<string, unknown>;
          } & Record<string, unknown>;
          buffer = buffer.slice(end + 1);
          if (stream) {
            Queue.offerUnsafe(stream.inputs, line);
            if (
              mock.autoReplyBarrierProbes &&
              line.type === "probe" &&
              line.x === -1 &&
              line.y === -1
            ) {
              stream.send({ type: "probe", x: -1, y: -1, editable: false });
            }
            continue;
          }
          const rpc = line.rpc ?? "";
          const params = line.params ?? {};
          mock.requests.push({ rpc, params });
          if (rpc === "stream") {
            if (mock.streamFailure) {
              socket.end(`${JSON.stringify(mock.streamFailure)}\n`);
              continue;
            }
            const closed = Promise.withResolvers<void>();
            socket.on("close", () => closed.resolve());
            stream = {
              params,
              inputs: runSync(Queue.unbounded<Record<string, unknown>>()),
              send: (message) => {
                if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
              },
              close: () => socket.destroy(),
              clientEnded: clientEnded.promise,
              closed: closed.promise,
            };
            stream.send({ ...mock.streamMeta, tabId: params.tabId });
            Queue.offerUnsafe(streams, stream);
            continue;
          }
          const reply = mock.replies.get(rpc)?.(params) ?? {
            ok: false,
            error: `no mock reply for ${rpc}`,
            code: "execution_error",
          };
          void Promise.resolve(reply).then((resolved) => {
            if (!socket.destroyed) socket.end(`${JSON.stringify(resolved)}\n`);
          });
        }
      });
      socket.on("error", () => undefined);
    });
    yield* Effect.callback<void>((resume) => {
      server.listen(path, () => resume(Effect.void));
    });
    return { mock, server, dir, sockets };
  }),
  ({ server, dir, sockets }) =>
    Effect.callback<void>((resume) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => {
        NodeFS.rmSync(dir, { recursive: true, force: true });
        resume(Effect.void);
      });
    }),
).pipe(Effect.map(({ mock }) => mock));

/** The Porthole client, pointed at `path`. */
export const layerAt = (path: string) =>
  PortholeBrowser.layer.pipe(
    Layer.provide(Layer.succeed(HostProcess.Environment, { PORTHOLE_BROWSER_SOCK: path })),
  );

export const missingSocketPath = () =>
  NodePath.join(NodeOS.tmpdir(), `ph-none-${NodeCrypto.randomBytes(4).toString("hex")}.sock`);

export const ok = (result: unknown): MockReply => ({ ok: true, result });
