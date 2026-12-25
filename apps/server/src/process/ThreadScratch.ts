// oxlint-disable effecttsgo/node-builtin-import -- a sync hash names the folder; no I/O.
import * as NodeCrypto from "node:crypto";

import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";

import * as ServerConfig from "../config.ts";

/** Names the thread a folder belongs to, since the folder's own name is only a hash. */
const MARKER = ".t3-thread";

const shortHash = (value: string, length: number) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex").slice(0, length);

/**
 * Temporary folders this server gives its agents, one per thread, so what they leave there has an
 * owner. Linux only: macOS has a per-user one whose path leaves sockets little room. Names are
 * hashes because a thread id can be longer than a socket path may be.
 */
export class ThreadScratch extends Context.Service<
  ThreadScratch,
  {
    /** Creates the thread's folder; undefined where agents keep the host's own. */
    readonly ensure: (threadId: ThreadId) => Effect.Effect<string | undefined>;
    readonly list: Effect.Effect<
      ReadonlyArray<{ readonly threadId: ThreadId; readonly directory: string }>
    >;
    readonly remove: (directory: string) => Effect.Effect<void, PlatformError.PlatformError>;
  }
>()("t3/process/ThreadScratch") {}

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  // Servers with their own state share the host's temporary folder.
  const root = path.join(environment.TMPDIR || "/tmp", `t3-${shortHash(stateDir, 8)}`);

  // Anyone can take a name in /tmp first.
  const ownsRoot = fileSystem.stat(root).pipe(
    Effect.map(({ uid }) => Option.getOrUndefined(uid) === process.getuid?.()),
    Effect.orElseSucceed(() => false),
  );

  const ensure: ThreadScratch["Service"]["ensure"] = Effect.fn("ThreadScratch.ensure")(
    function* (threadId) {
      if (platform !== "linux") return undefined;
      yield* fileSystem.makeDirectory(root, { recursive: true, mode: 0o700 });
      if (!(yield* ownsRoot)) return undefined;
      const directory = path.join(root, shortHash(threadId, 12));
      yield* fileSystem.makeDirectory(directory, { recursive: true, mode: 0o700 });
      yield* fileSystem.writeFileString(path.join(directory, MARKER), threadId);
      return directory;
    },
    Effect.catch((cause) =>
      Effect.as(Effect.logWarning("Could not create a thread's scratch folder", cause), undefined),
    ),
  );

  const list: ThreadScratch["Service"]["list"] = Effect.gen(function* () {
    if (platform !== "linux" || !(yield* ownsRoot)) return [];
    const names = yield* fileSystem.readDirectory(root);
    const folders = yield* Effect.forEach(
      names,
      Effect.fnUntraced(function* (name) {
        const directory = path.join(root, name);
        const owner = yield* fileSystem
          .readFileString(path.join(directory, MARKER))
          .pipe(Effect.orElseSucceed(() => ""));
        // A changed marker would point cleanup at another thread's folder.
        return owner !== "" && shortHash(owner, 12) === name
          ? [{ threadId: ThreadId.make(owner), directory }]
          : [];
      }),
      { concurrency: 16 },
    );
    return folders.flat();
  }).pipe(
    Effect.orElseSucceed(() => []),
    Effect.withSpan("ThreadScratch.list"),
  );

  const remove: ThreadScratch["Service"]["remove"] = Effect.fn("ThreadScratch.remove")(
    (directory) => fileSystem.remove(directory, { recursive: true, force: true }),
  );

  return ThreadScratch.of({ ensure, list, remove });
});

export const layer = Layer.effect(ThreadScratch, make);
