// @effect-diagnostics nodeBuiltinImport:off globalJsonInEffect:off - Porthole speaks newline-delimited JSON over a Unix socket.
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

const DEFAULT_TIMEOUT = Duration.seconds(30);
/** Exceeds Porthole's 60s daemon RPC timeout so `open` gets the daemon's reply or error first. */
const OPEN_TIMEOUT = Duration.seconds(65);
/** A connect to a missing socket fails at once; a stuck daemon must not hold up the panel. */
const STREAM_OPEN_TIMEOUT = Duration.seconds(15);

export const PortholeErrorCode = Schema.Literals([
  "unavailable",
  "not_connected",
  "no_access",
  "tab_not_found",
  "stale_ref",
  "invalid_argument",
  "unauthorized",
  "timeout",
  "execution_error",
  "protocol",
]);
export type PortholeErrorCode = typeof PortholeErrorCode.Type;

export class PortholeBrowserError extends Schema.TaggedError<PortholeBrowserError>()(
  "PortholeBrowserError",
  {
    rpc: Schema.String,
    code: PortholeErrorCode,
    /** Porthole's own explanation, written for agents, such as how to share a window. */
    description: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    if (this.description) return this.description;
    return this.code === "unavailable"
      ? "The Porthole browser service is not running."
      : `Porthole ${this.rpc} failed (${this.code}).`;
  }
}

const Viewport = Schema.Struct({ width: Schema.Number, height: Schema.Number });

const Status = Schema.Struct({
  connected: Schema.Boolean,
  sharedWindows: Schema.Number,
  reason: Schema.optional(Schema.String),
  machineSelf: Schema.optional(Schema.String),
});
export type PortholeStatus = typeof Status.Type;

const TabInfo = Schema.Struct({
  tabId: Schema.String,
  windowId: Schema.String,
  url: Schema.String,
  title: Schema.optional(Schema.String),
  owner: Schema.optional(Schema.String),
  viewport: Schema.optional(Viewport),
});
const Tabs = Schema.Struct({
  connected: Schema.Boolean,
  sharedWindows: Schema.Number,
  tabs: Schema.Array(TabInfo),
});
export type PortholeTabs = typeof Tabs.Type;

const Meta = Schema.Struct({
  tabId: Schema.String,
  url: Schema.String,
  title: Schema.String,
  loading: Schema.Boolean,
  windowId: Schema.optional(Schema.String),
  viewport: Schema.optional(Viewport),
});
export type PortholeMeta = typeof Meta.Type;

const Screenshot = Schema.Struct({
  mimeType: Schema.String,
  data: Schema.String,
  width: Schema.Number,
  height: Schema.Number,
});
const Snapshot = Schema.Struct({
  url: Schema.String,
  title: Schema.String,
  loading: Schema.Boolean,
  visibleText: Schema.String,
  lines: Schema.Array(Schema.String),
  viewport: Viewport,
  screenshot: Schema.optional(Screenshot),
});
export type PortholeSnapshot = typeof Snapshot.Type;

const ActResult = Schema.Struct({
  selected: Schema.optional(Schema.Array(Schema.String)),
  files: Schema.optional(Schema.Array(Schema.String)),
});
const EvaluateResult = Schema.Struct({
  value: Schema.optional(Schema.Unknown),
  truncated: Schema.optional(Schema.Boolean),
  bytes: Schema.optional(Schema.Number),
});
const WaitForResult = Schema.Struct({ url: Schema.String, title: Schema.String });
const CloseResult = Schema.Struct({ closed: Schema.Boolean });

const Reply = Schema.Struct({
  ok: Schema.Boolean,
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.String),
  code: Schema.optional(Schema.String),
});
const decodeReply = Schema.decodeUnknownOption(Reply);
const isErrorCode = Schema.is(PortholeErrorCode);

/** A Porthole target: a snapshot ref such as 3, or a CSS selector. */
export type PortholeTarget = { readonly ref: number } | { readonly selector: string };

export type PortholeAct =
  | ({ readonly action: "click"; readonly button?: string; readonly clickCount?: number } & Point)
  | ({ readonly action: "hover" } & Point)
  | {
      readonly action: "type" | "fill";
      readonly text: string;
      readonly clear?: boolean;
      readonly target?: PortholeTarget;
    }
  | {
      readonly action: "press";
      readonly key: string;
      readonly modifiers?: ReadonlyArray<string>;
      readonly target?: PortholeTarget;
    }
  | {
      readonly action: "select";
      readonly values: ReadonlyArray<string>;
      readonly target: PortholeTarget;
    }
  | ({ readonly action: "scroll"; readonly deltaX: number; readonly deltaY: number } & Point)
  | { readonly action: "drag"; readonly source: PortholeTarget; readonly to: PortholeTarget }
  | {
      readonly action: "upload";
      readonly paths: ReadonlyArray<string>;
      readonly target: PortholeTarget;
    };
type Point = {
  readonly target?: PortholeTarget;
  readonly x?: number;
  readonly y?: number;
};

export type PortholeStreamMessage =
  | {
      readonly type: "meta";
      readonly url: string;
      readonly title: string;
      readonly loading: boolean;
      readonly canGoBack: boolean;
      readonly canGoForward: boolean;
      readonly viewport: { readonly width: number; readonly height: number };
    }
  | { readonly type: "frame"; readonly data: Uint8Array; readonly mimeType: string }
  | { readonly type: "probe"; readonly x: number; readonly y: number; readonly editable: boolean }
  | { readonly type: "gone"; readonly reason: "closed" | "revoked" | "disconnected" };

/** Viewer input Porthole's stream takes, in its own wire shape. */
export type PortholeStreamInput = { readonly type: string } & Record<string, unknown>;

export interface PortholeStream {
  /** Ends after `gone`, which a closed socket also reports. */
  readonly messages: Stream.Stream<PortholeStreamMessage>;
  readonly send: (input: PortholeStreamInput) => Effect.Effect<void>;
  /** Whether Porthole sent EOF on its side of the stream socket, confirming `run()` exited. */
  readonly peerEnded: () => boolean;
  /** Half-closes the socket and waits up to `timeoutMs` for peer EOF from Porthole. */
  readonly close: (timeoutMs: number) => Effect.Effect<boolean>;
}

export interface PortholeCallOptions {
  /** The T3 Code session Porthole records as the tab's owner, `t3:<threadId>`. */
  readonly session?: string;
  readonly timeout?: Duration.Input;
}

export class PortholeBrowser extends Context.Service<
  PortholeBrowser,
  {
    readonly status: Effect.Effect<PortholeStatus, PortholeBrowserError>;
    readonly tabs: Effect.Effect<PortholeTabs, PortholeBrowserError>;
    readonly ownTabs: (
      options: PortholeCallOptions & { readonly session: string },
    ) => Effect.Effect<PortholeTabs, PortholeBrowserError>;
    readonly open: (
      input: { readonly url?: string },
      options?: PortholeCallOptions,
    ) => Effect.Effect<PortholeMeta, PortholeBrowserError>;
    readonly navigate: (
      input: {
        readonly tabId: string;
        readonly url: string;
        readonly readiness?: "load" | "domContentLoaded" | "none";
        readonly timeoutMs?: number;
      },
      options?: PortholeCallOptions,
    ) => Effect.Effect<PortholeMeta, PortholeBrowserError>;
    readonly close: (
      input: { readonly tabId: string; readonly force?: boolean },
      options?: PortholeCallOptions,
    ) => Effect.Effect<boolean, PortholeBrowserError>;
    readonly snapshot: (
      input: {
        readonly tabId: string;
        readonly includeImage: boolean;
        readonly fullScreenshot?: boolean;
      },
      options?: PortholeCallOptions,
    ) => Effect.Effect<PortholeSnapshot, PortholeBrowserError>;
    readonly act: (
      input: { readonly tabId: string; readonly timeoutMs?: number } & PortholeAct,
      options?: PortholeCallOptions,
    ) => Effect.Effect<typeof ActResult.Type, PortholeBrowserError>;
    readonly evaluate: (
      input: {
        readonly tabId: string;
        readonly expression: string;
        readonly awaitPromise?: boolean;
      },
      options?: PortholeCallOptions,
    ) => Effect.Effect<typeof EvaluateResult.Type, PortholeBrowserError>;
    readonly waitFor: (
      input: {
        readonly tabId: string;
        readonly target?: PortholeTarget;
        readonly text?: string;
        readonly urlIncludes?: string;
        readonly timeoutMs?: number;
      },
      options?: PortholeCallOptions,
    ) => Effect.Effect<typeof WaitForResult.Type, PortholeBrowserError>;
    /** A live view of one tab, paced by `ack`, that also takes a person's input. */
    readonly stream: (input: {
      readonly tabId: string;
      readonly quality: number;
      readonly maxWidth: number;
      readonly maxHeight: number;
    }) => Effect.Effect<PortholeStream, PortholeBrowserError, Scope.Scope>;
  }
>()("t3/preview/PortholeBrowser") {}

const socketPath = (env: NodeJS.ProcessEnv) =>
  env.PORTHOLE_BROWSER_SOCK ||
  NodePath.join(env.XDG_RUNTIME_DIR || NodeOS.tmpdir(), "porthole", "browser.sock");

const connectFailure = (rpc: string, cause: unknown) =>
  new PortholeBrowserError({
    rpc,
    // A missing, dead, or unbindable Unix socket path means Porthole is not running here.
    code: ["ENOENT", "ECONNREFUSED", "ENOTDIR", "EACCES", "ENAMETOOLONG", "EINVAL"].includes(
      (cause as NodeJS.ErrnoException).code ?? "",
    )
      ? "unavailable"
      : "execution_error",
    cause,
  });

/** One line of Porthole's reply, or why there was none. */
const replyError = (rpc: string, line: string) => {
  const reply = decodeReply(safeParse(line));
  if (reply._tag === "None") return new PortholeBrowserError({ rpc, code: "protocol" });
  if (reply.value.ok) return null;
  return new PortholeBrowserError({
    rpc,
    code: isErrorCode(reply.value.code) ? reply.value.code : "execution_error",
    ...(reply.value.error ? { description: reply.value.error.slice(0, 1000) } : {}),
  });
};

const safeParse = (line: string): unknown => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

/** Splits newline-delimited JSON as it arrives. */
const lineReader = (onLine: (line: string) => void) => {
  let buffer = "";
  return (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (line) onLine(line);
    }
  };
};

const StreamMessage = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("meta"),
    url: Schema.String,
    title: Schema.String,
    loading: Schema.Boolean,
    canGoBack: Schema.Boolean,
    canGoForward: Schema.Boolean,
    viewport: Viewport,
  }),
  Schema.Struct({ type: Schema.Literal("frame"), mimeType: Schema.String, data: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("probe"),
    x: Schema.Number,
    y: Schema.Number,
    editable: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("gone"),
    reason: Schema.Literals(["closed", "revoked", "disconnected"]),
  }),
]);
const decodeStreamMessage = Schema.decodeUnknownOption(StreamMessage);

const make = Effect.gen(function* () {
  const path = socketPath(yield* HostProcess.Environment);

  // Every request opens its own connection: Porthole answers each with one line, then closes.
  const call = Effect.fn("PortholeBrowser.call")(function* <S extends Schema.Top>(
    rpc: string,
    schema: S,
    params: Record<string, unknown>,
    options?: PortholeCallOptions,
  ) {
    const raw = yield* Effect.callback<unknown, PortholeBrowserError>((resume) => {
      const socket = NodeNet.createConnection(path);
      let settled = false;
      const settle = (effect: Effect.Effect<unknown, PortholeBrowserError>) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resume(effect);
      };
      socket.setEncoding("utf8");
      socket.on("connect", () => {
        socket.write(
          `${JSON.stringify({
            rpc,
            params: options?.session ? { ...params, session: options.session } : params,
          })}\n`,
        );
      });
      socket.on(
        "data",
        lineReader((line) => {
          const error = replyError(rpc, line);
          settle(error ? Effect.fail(error) : Effect.succeed(safeParse(line)));
        }),
      );
      socket.on("error", (cause) => settle(Effect.fail(connectFailure(rpc, cause))));
      socket.on("close", () =>
        settle(Effect.fail(new PortholeBrowserError({ rpc, code: "protocol" }))),
      );
      return Effect.sync(() => {
        settled = true;
        socket.destroy();
      });
    }).pipe(
      Effect.timeoutOrElse({
        duration: options?.timeout ?? DEFAULT_TIMEOUT,
        orElse: () => Effect.fail(new PortholeBrowserError({ rpc, code: "timeout" })),
      }),
    );
    return yield* Schema.decodeUnknownEffect(schema)((raw as { result?: unknown }).result).pipe(
      Effect.mapError((cause) => new PortholeBrowserError({ rpc, code: "protocol", cause })),
    ) as Effect.Effect<S["Type"], PortholeBrowserError, S["DecodingServices"]>;
  });

  const timed = (timeoutMs: number | undefined, options?: PortholeCallOptions) =>
    timeoutMs === undefined ? options : { ...options, timeout: Duration.millis(timeoutMs + 5000) };

  const stream: PortholeBrowser["Service"]["stream"] = Effect.fn("PortholeBrowser.stream")(
    function* (input) {
      const messages = yield* Queue.unbounded<PortholeStreamMessage>();
      let peerEnded = false;
      const socket = yield* Effect.acquireRelease(
        Effect.callback<NodeNet.Socket, PortholeBrowserError>((resume) => {
          const socket = NodeNet.createConnection(path);
          let opened = false;
          let ended = false;
          const end = (message?: PortholeStreamMessage) => {
            if (ended) return;
            ended = true;
            if (message) Queue.offerUnsafe(messages, message);
            Queue.offerUnsafe(messages, { type: "gone", reason: "disconnected" });
          };
          const fail = (error: PortholeBrowserError) => {
            if (opened) return end();
            opened = true;
            socket.destroy();
            resume(Effect.fail(error));
          };
          socket.setEncoding("utf8");
          socket.on("connect", () => {
            socket.write(`${JSON.stringify({ rpc: "stream", params: input })}\n`);
          });
          socket.on(
            "data",
            lineReader((line) => {
              const value = safeParse(line);
              // A stream that cannot start answers with one ordinary error reply.
              if (!opened && (value as { ok?: unknown } | null)?.ok === false) {
                return fail(replyError("stream", line)!);
              }
              if (!opened) {
                opened = true;
                resume(Effect.succeed(socket));
              }
              const decoded = decodeStreamMessage(value);
              if (decoded._tag === "None" || ended) return;
              const message = decoded.value;
              if (message.type === "gone") return end(message);
              Queue.offerUnsafe(
                messages,
                message.type === "frame"
                  ? { ...message, data: Buffer.from(message.data, "base64") }
                  : message,
              );
            }),
          );
          socket.on("end", () => {
            peerEnded = true;
          });
          socket.on("error", (cause) => fail(connectFailure("stream", cause)));
          socket.on("close", () =>
            fail(new PortholeBrowserError({ rpc: "stream", code: "protocol" })),
          );
          return Effect.sync(() => socket.destroy());
        }).pipe(
          Effect.timeoutOrElse({
            duration: STREAM_OPEN_TIMEOUT,
            orElse: () => Effect.fail(new PortholeBrowserError({ rpc: "stream", code: "timeout" })),
          }),
        ),
        (socket) => Effect.sync(() => socket.destroy()),
      );
      return {
        messages: Stream.fromQueue(messages).pipe(
          Stream.takeUntil((message) => message.type === "gone"),
        ),
        send: (message) =>
          Effect.sync(() => {
            if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
          }),
        peerEnded: () => peerEnded,
        close: (timeoutMs) =>
          Effect.callback<boolean>((resume) => {
            if (peerEnded) {
              resume(Effect.succeed(true));
              return;
            }
            if (socket.destroyed) {
              resume(Effect.succeed(false));
              return;
            }
            let settled = false;
            const finish = (confirmed: boolean) => {
              if (settled) return;
              settled = true;
              cleanup();
              resume(Effect.succeed(confirmed));
            };
            const onEnd = () => finish(true);
            const onAbort = () => finish(peerEnded);
            const cleanup = () => {
              socket.off("end", onEnd);
              socket.off("close", onAbort);
              socket.off("error", onAbort);
            };
            socket.once("end", onEnd);
            socket.once("close", onAbort);
            socket.once("error", onAbort);
            socket.end();
            return Effect.sync(cleanup);
          }).pipe(
            Effect.timeoutOrElse({
              duration: Duration.millis(timeoutMs),
              orElse: () =>
                Effect.sync(() => {
                  if (!socket.destroyed) socket.destroy();
                  return peerEnded;
                }),
            }),
          ),
      } satisfies PortholeStream;
    },
  );

  const targetParams = (target: PortholeTarget | undefined) =>
    target === undefined
      ? {}
      : "ref" in target
        ? { ref: target.ref }
        : { selector: target.selector };

  return PortholeBrowser.of({
    status: call("status", Status, {}, { timeout: Duration.seconds(5) }),
    tabs: call("tabs", Tabs, {}, { timeout: Duration.seconds(10) }),
    ownTabs: Effect.fn("PortholeBrowser.ownTabs")((options) =>
      call("tabs", Tabs, { mine: true }, { timeout: Duration.seconds(10), ...options }),
    ),
    open: Effect.fn("PortholeBrowser.open")((input, options) =>
      call("open", Meta, input.url ? { url: input.url } : {}, {
        timeout: OPEN_TIMEOUT,
        ...options,
      }),
    ),
    navigate: Effect.fn("PortholeBrowser.navigate")((input, options) =>
      call("navigate", Meta, input, timed(input.timeoutMs, options)),
    ),
    close: Effect.fn("PortholeBrowser.close")((input, options) =>
      call(
        "close",
        CloseResult,
        input.force === false ? { tabId: input.tabId } : { tabId: input.tabId, force: true },
        options,
      ).pipe(Effect.map((result) => result.closed)),
    ),
    snapshot: Effect.fn("PortholeBrowser.snapshot")((input, options) =>
      call("snapshot", Snapshot, input, options),
    ),
    act: Effect.fn("PortholeBrowser.act")((input, options) => {
      const { tabId, timeoutMs, ...act } = input;
      const params: Record<string, unknown> = { tabId, action: act.action };
      if (timeoutMs !== undefined) params.timeoutMs = timeoutMs;
      switch (act.action) {
        case "drag":
          params.sourceRef = "ref" in act.source ? act.source.ref : undefined;
          params.sourceSelector = "selector" in act.source ? act.source.selector : undefined;
          params.targetRef = "ref" in act.to ? act.to.ref : undefined;
          params.targetSelector = "selector" in act.to ? act.to.selector : undefined;
          break;
        default: {
          const { action: _action, target, ...rest } = act;
          Object.assign(params, rest, targetParams(target));
        }
      }
      return call("act", ActResult, params, timed(timeoutMs, options));
    }),
    evaluate: Effect.fn("PortholeBrowser.evaluate")((input, options) =>
      call("evaluate", EvaluateResult, input, options),
    ),
    waitFor: Effect.fn("PortholeBrowser.waitFor")((input, options) => {
      const { target, ...rest } = input;
      return call(
        "waitFor",
        WaitForResult,
        { ...rest, ...targetParams(target) },
        timed(input.timeoutMs, options),
      );
    }),
    stream,
  });
});

export const layer = Layer.effect(PortholeBrowser, make);
