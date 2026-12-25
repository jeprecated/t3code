import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  LARGE_THREAD_DISK_BYTES,
  threadDiskBytes,
  ThreadDiskUsage as ThreadDiskUsageEntry,
} from "@t3tools/contracts/threadDiskUsage";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { readOwnerThread } from "../orchestration-v2/ownerThread.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadScratch from "../process/ThreadScratch.ts";
import * as ProcessRunner from "../processRunner.ts";
import { forkParked } from "../serverActivation.ts";

/** Adding up a large worktree reads all its folders, so a size is reused for a while. */
const VIEWED_MAX_AGE_MS = 5 * 60_000;
const WORKED_MAX_AGE_MS = 30 * 60_000;
const MEASURE_TIMEOUT = Duration.minutes(3);
const SWEEP_INTERVAL = Duration.hours(1);
const SCRATCH_KEEP_MS = 7 * 24 * 60 * 60_000;

const Stored = Schema.fromJsonString(Schema.Array(ThreadDiskUsageEntry));
const decodeStored = Schema.decodeEffect(Stored);
const encodeStored = Schema.encodeEffect(Stored);

/** Adds up `du -k` output, one line per folder. */
const diskUsageBytes = (output: string): number =>
  output.split("\n").reduce((total, line) => {
    const kilobytes = /^(\d+)\s/.exec(line)?.[1];
    return kilobytes === undefined ? total : total + Number(kilobytes) * 1024;
  }, 0);

/** How much disk each thread holds. Subagents count toward the thread a person sees them in. */
export class ThreadDiskUsage extends Context.Service<
  ThreadDiskUsage,
  {
    /** The last known size at once, then a new one when it is out of date. */
    readonly changes: (threadId: ThreadId) => Stream.Stream<ThreadDiskUsageEntry | null>;
    /** Threads worth marking in a list. */
    readonly large: Stream.Stream<ReadonlyArray<ThreadDiskUsageEntry>>;
    readonly measureAfterWork: (threadId: ThreadId) => Effect.Effect<void>;
    /** Refreshes the large ones and removes the scratch folders of threads archived a while ago. */
    readonly sweep: Effect.Effect<void>;
  }
>()("t3/diagnostics/ThreadDiskUsage") {}

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const scratch = yield* ThreadScratch.ThreadScratch;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const layerScope = yield* Scope.Scope;
  const storePath = path.join(stateDir, "thread-disk-usage.json");
  const stored = yield* fileSystem.readFileString(storePath).pipe(
    Effect.flatMap(decodeStored),
    Effect.orElseSucceed((): ReadonlyArray<ThreadDiskUsageEntry> => []),
  );
  const known = yield* SubscriptionRef.make<ReadonlyMap<ThreadId, ThreadDiskUsageEntry>>(
    new Map(stored.map((entry) => [entry.threadId, entry])),
  );
  // One at a time: two walks at once only make the disk seek between them.
  const lock = yield* Semaphore.make(1);

  const update = Effect.fn("ThreadDiskUsage.update")(
    function* (
      change: (
        current: ReadonlyMap<ThreadId, ThreadDiskUsageEntry>,
      ) => ReadonlyMap<ThreadId, ThreadDiskUsageEntry>,
    ) {
      const next = yield* SubscriptionRef.updateAndGet(known, change);
      const json = yield* encodeStored([...next.values()]);
      yield* fileSystem.writeFileString(storePath, json);
    },
    Effect.catch((cause) => Effect.logWarning("Could not save thread disk usage", cause)),
  );

  const readOwner = (threadId: ThreadId) => readOwnerThread(projections, threadId);

  const sizeOf = Effect.fnUntraced(function* (directories: ReadonlyArray<string>) {
    const present = yield* Effect.filter(directories, (directory) =>
      fileSystem.exists(directory).pipe(Effect.orElseSucceed(() => false)),
    );
    if (present.length === 0) return 0;
    // Unreadable folders make du fail after it has printed what it could read.
    const result = yield* processRunner.run({
      command: "nice",
      args: ["-n", "19", "du", "-skx", "--", ...present],
      timeout: MEASURE_TIMEOUT,
    });
    return diskUsageBytes(result.stdout);
  });

  const measure = Effect.fn("ThreadDiskUsage.measure")(
    function* (threadId: ThreadId, maxAgeMs: number) {
      if (platform === "win32") return;
      const owner = yield* readOwner(threadId);
      if (owner === null || owner.deletedAt !== null) return;
      const last = (yield* SubscriptionRef.get(known)).get(owner.id);
      const startedAtMs = yield* Clock.currentTimeMillis;
      if (last !== undefined && startedAtMs - last.measuredAtMs < maxAgeMs) return;
      const worktrees = new Set(owner.worktreePath === null ? [] : [owner.worktreePath]);
      const scratches: Array<string> = [];
      for (const folder of yield* scratch.list) {
        const member = yield* projections.getThreadShell(folder.threadId);
        if (member === null || (yield* readOwner(folder.threadId))?.id !== owner.id) continue;
        scratches.push(folder.directory);
        if (member.worktreePath !== null) worktrees.add(member.worktreePath);
      }
      const entry = {
        threadId: owner.id,
        worktreeBytes: yield* sizeOf([...worktrees]),
        scratchBytes: yield* sizeOf(scratches),
        measuredAtMs: yield* Clock.currentTimeMillis,
      };
      yield* update((current) => new Map(current).set(owner.id, entry));
    },
    lock.withPermits(1),
    Effect.catch((cause) => Effect.logWarning("Could not measure a thread's disk usage", cause)),
  );

  const measureAfterWork: ThreadDiskUsage["Service"]["measureAfterWork"] = Effect.fn(
    "ThreadDiskUsage.measureAfterWork",
  )((threadId) => measure(threadId, WORKED_MAX_AGE_MS));

  const changes: ThreadDiskUsage["Service"]["changes"] = (threadId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Owned by the service: leaving the thread must not waste a walk that has begun.
        yield* measure(threadId, VIEWED_MAX_AGE_MS).pipe(Effect.forkIn(layerScope));
        const owner = yield* readOwner(threadId).pipe(Effect.orElseSucceed(() => null));
        return SubscriptionRef.changes(known).pipe(
          Stream.map((current) => current.get(owner?.id ?? threadId) ?? null),
          Stream.changes,
        );
      }),
    );

  const large: ThreadDiskUsage["Service"]["large"] = SubscriptionRef.changes(known).pipe(
    Stream.map((current) =>
      [...current.values()].filter((entry) => threadDiskBytes(entry) >= LARGE_THREAD_DISK_BYTES),
    ),
    Stream.changesWith(
      (left, right) =>
        left.length === right.length && left.every((entry, index) => entry === right[index]),
    ),
  );

  const removeScratch = Effect.fnUntraced(function* (folder: {
    readonly threadId: ThreadId;
    readonly directory: string;
  }) {
    const owner = yield* readOwner(folder.threadId);
    const endedAt = owner?.deletedAt ?? owner?.archivedAt ?? null;
    const nowMs = yield* Clock.currentTimeMillis;
    if (endedAt === null || nowMs - DateTime.toEpochMillis(endedAt) < SCRATCH_KEEP_MS) return;
    yield* scratch.remove(folder.directory);
  });

  const sweep: ThreadDiskUsage["Service"]["sweep"] = Effect.gen(function* () {
    yield* Effect.forEach(
      yield* scratch.list,
      (folder) =>
        removeScratch(folder).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not remove a thread's scratch folder", cause),
          ),
        ),
      { discard: true },
    );
    for (const entry of (yield* SubscriptionRef.get(known)).values()) {
      const thread = yield* projections.getThreadShell(entry.threadId);
      if (thread === null || thread.deletedAt !== null || thread.archivedAt !== null) {
        yield* update((current) => {
          const next = new Map(current);
          next.delete(entry.threadId);
          return next;
        });
      } else if (threadDiskBytes(entry) >= LARGE_THREAD_DISK_BYTES) {
        // A cleanup outside a turn is the usual way one of these shrinks.
        yield* measure(entry.threadId, WORKED_MAX_AGE_MS);
      }
    }
  }).pipe(
    Effect.catch((cause) => Effect.logWarning("Could not tidy thread disk usage", cause)),
    Effect.withSpan("ThreadDiskUsage.sweep"),
  );

  return ThreadDiskUsage.of({
    changes,
    large,
    measureAfterWork,
    sweep,
  });
});

export const layer = Layer.effect(ThreadDiskUsage, make);

/** Measures threads as they finish work. Separate from the service, which the orchestrator precedes. */
export const layerWorker = Layer.effectDiscard(
  Effect.gen(function* () {
    const usage = yield* ThreadDiskUsage;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* forkParked(usage.sweep.pipe(Effect.repeat(Schedule.spaced(SWEEP_INTERVAL))));
    yield* forkParked(
      Stream.runForEach(orchestrator.streamReactorEvents("lifecycle"), (event) =>
        event.type === "run.updated" && event.payload.status === "completed"
          ? Effect.forkScoped(usage.measureAfterWork(event.threadId))
          : Effect.void,
      ),
    );
  }),
);
