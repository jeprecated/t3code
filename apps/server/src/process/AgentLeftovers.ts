import {
  AGENT_LEFTOVER_KEEP_HOURS,
  type AgentLeftover,
  AgentLeftoversResolveError,
  type AgentLeftoversResolveInput,
} from "@t3tools/contracts/agentLeftovers";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { type AgentControlGroups, AgentScope } from "@t3tools/shared/AgentScope";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { AGENT_THREAD_ENV } from "../preview/PortScanner.ts";
import * as ProcessLauncher from "./ProcessLauncher.ts";
import {
  type AgentUnit,
  detachedUnits,
  externallyUsedPorts,
  listeningPorts,
  parseNetTcp,
  parseProcStat,
  type ProcStat,
  processLabel,
  type TcpSocket,
} from "./agentLeftoverProcesses.ts";

const SAMPLE_INTERVAL = Duration.minutes(1);
const QUIET_MS = 10 * 60_000;
/** A settled thread's server may still be read in a browser that keeps no connection open. */
const SETTLED_SERVER_QUIET_MS = 4 * 60 * 60_000;
const KEEP_MS = AGENT_LEFTOVER_KEEP_HOURS * 60 * 60_000;
/** Share of one core below which a process is only running its own timers. */
const QUIET_CPU_SHARE = 0.01;
/** Linux reports process times in USER_HZ, which is 100 on every architecture Node runs on. */
const TICK_MS = 10;
const MEMORY_STEP_BYTES = 16 * 1024 * 1024;
/** Smaller ones are not worth asking about, unless a port they hold keeps the agent session open. */
const LISTED_MEMORY_BYTES = 48 * 1024 * 1024;
const STOP_GRACE = Duration.seconds(5);
const STOP_POLL = Duration.millis(250);

interface Tracked {
  readonly ticks: ReadonlyMap<number, number>;
  readonly quietSinceMs: number;
}

interface Listed extends AgentLeftover {
  /** The thread a person sees it in: subagents live inside their parent's view. */
  readonly ownerThreadId: ThreadId;
}

/**
 * Processes agents started and left running, such as a build daemon or an emulator's helper. Only
 * processes inside this server's own agent scopes count: anything that moved to its own service or
 * scope, such as a container, was meant to outlive the agent. Empty where agents run unscoped.
 */
export class AgentLeftovers extends Context.Service<
  AgentLeftovers,
  {
    /** Leftovers of the thread and its subagents, now and after each change. */
    readonly changes: (threadId: ThreadId) => Stream.Stream<ReadonlyArray<AgentLeftover>>;
    readonly resolve: (
      input: AgentLeftoversResolveInput,
    ) => Effect.Effect<void, AgentLeftoversResolveError>;
    /** Whether a person chose to keep something these threads left, which their session would end. */
    readonly isKept: (threadIds: ReadonlySet<ThreadId>) => Effect.Effect<boolean>;
    /** What was closed since the thread's last turn, once. */
    readonly takeClosed: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<string>>;
  }
>()("t3/process/AgentLeftovers") {}

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const agentScope = yield* AgentScope;
  const processLauncher = yield* ProcessLauncher.ProcessLauncher;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const listed = yield* SubscriptionRef.make<ReadonlyArray<Listed>>([]);
  const tracked = new Map<string, Tracked>();
  const keptUntil = new Map<string, { readonly threadId: ThreadId; readonly untilMs: number }>();
  const closed = new Map<ThreadId, Array<string>>();
  let sampledAtMs: number | undefined;
  const lock = yield* Semaphore.make(1);

  // Untraced: a sample reads hundreds of these.
  const readText = (path: string) =>
    fileSystem.readFileString(path).pipe(Effect.orElseSucceed(() => ""));

  const readThread = (pid: number, scopeThreadId: string | undefined) =>
    readText(`/proc/${pid}/environ`).pipe(
      Effect.map((environ) => {
        const prefix = `${AGENT_THREAD_ENV}=`;
        const own = environ
          .split("\0")
          .find((entry) => entry.startsWith(prefix))
          ?.slice(prefix.length)
          .trim();
        const threadId = own || scopeThreadId;
        return threadId ? ThreadId.make(threadId) : undefined;
      }),
    );

  const readScope = Effect.fnUntraced(function* (scope: AgentControlGroups["scopes"][number]) {
    const pids = (yield* readText(`/sys/fs/cgroup${scope.path}/cgroup.procs`))
      .split("\n")
      .map(Number)
      .filter((pid) => pid > 0);
    const processes = yield* Effect.forEach(
      pids,
      (pid) => readText(`/proc/${pid}/stat`).pipe(Effect.map(parseProcStat)),
      { concurrency: 16 },
    );
    const launcherPid = yield* processLauncher.currentPid;
    const units = detachedUnits(
      processes.filter((process) => process !== null),
      new Set([process.pid, ...(launcherPid === undefined ? [] : [launcherPid])]),
    );
    return units.map((unit) => ({ unit, scopeThreadId: scope.threadId }));
  });

  const readUnits = Effect.fn("AgentLeftovers.readUnits")(function* () {
    const groups = yield* agentScope.controlGroups;
    if (groups === undefined) return [];
    return (yield* Effect.forEach(groups.scopes, readScope, { concurrency: 4 })).flat();
  });

  const readPorts = Effect.fnUntraced(function* (
    unit: AgentUnit,
    sockets: ReadonlyArray<TcpSocket>,
  ) {
    const inodes = new Set<string>();
    for (const { pid } of unit.processes) {
      const directory = `/proc/${pid}/fd`;
      const fds = yield* fileSystem
        .readDirectory(directory)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      const targets = yield* Effect.forEach(
        fds,
        (fd) => fileSystem.readLink(`${directory}/${fd}`).pipe(Effect.orElseSucceed(() => "")),
        { concurrency: 16 },
      );
      for (const target of targets) {
        const inode = /^socket:\[(\d+)\]$/.exec(target)?.[1];
        if (inode !== undefined) inodes.add(inode);
      }
    }
    const ports = listeningPorts(sockets, inodes);
    return { ports, used: externallyUsedPorts(sockets, inodes, ports).length > 0 };
  });

  const readMemory = Effect.fnUntraced(function* (unit: AgentUnit) {
    const sizes = yield* Effect.forEach(unit.processes, ({ pid }) =>
      readText(`/proc/${pid}/status`).pipe(
        Effect.map((status) =>
          [...status.matchAll(/^(?:VmRSS|VmSwap):\s+(\d+) kB$/gm)].reduce(
            (total, match) => total + Number(match[1]) * 1024,
            0,
          ),
        ),
      ),
    );
    const total = sizes.reduce((sum, size) => sum + size, 0);
    return Math.round(total / MEMORY_STEP_BYTES) * MEMORY_STEP_BYTES;
  });

  const readOwner = Effect.fnUntraced(function* (threadId: ThreadId) {
    const own = yield* projections.getThreadShell(threadId);
    let owner = own;
    const seen = new Set<ThreadId>();
    while (
      owner !== null &&
      owner.lineage.relationshipToParent === "subagent" &&
      owner.lineage.parentThreadId !== null &&
      !seen.has(owner.id)
    ) {
      seen.add(owner.id);
      const parent = yield* projections.getThreadShell(owner.lineage.parentThreadId);
      if (parent === null) break;
      owner = parent;
    }
    return {
      ownerThreadId: owner?.id ?? threadId,
      done:
        own !== null &&
        own.activeRunId === null &&
        owner !== null &&
        (owner.deletedAt !== null ||
          owner.archivedAt !== null ||
          owner.settledOverride === "settled"),
    };
  });

  const isSame = (before: ProcStat) =>
    readText(`/proc/${before.pid}/stat`).pipe(
      Effect.map((stat) => {
        const now = parseProcStat(stat);
        return now !== null && now.startTicks === before.startTicks && now.state !== "Z";
      }),
    );

  /** Succeeds with whether every process of the unit is gone. */
  const stop = Effect.fn("AgentLeftovers.stop")(function* (unit: AgentUnit) {
    const signal = (signalName: "SIGTERM" | "SIGKILL") =>
      Effect.forEach(
        unit.processes,
        (target) =>
          isSame(target).pipe(
            Effect.map((same) => {
              if (!same) return;
              try {
                process.kill(target.pid, signalName);
              } catch {
                // It exited between the check and the signal.
              }
            }),
          ),
        { discard: true },
      );
    const anyRunning = Effect.forEach(unit.processes, isSame).pipe(
      Effect.map((running) => running.includes(true)),
    );
    const waitForExit = Effect.gen(function* () {
      const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(STOP_GRACE);
      while (yield* anyRunning) {
        if ((yield* Clock.currentTimeMillis) >= deadline) return false;
        yield* Effect.sleep(STOP_POLL);
      }
      return true;
    });
    yield* signal("SIGTERM");
    if (yield* waitForExit) return true;
    yield* signal("SIGKILL");
    return yield* waitForExit;
  });

  const forget = Effect.fnUntraced(function* (leftover: AgentLeftover) {
    tracked.delete(leftover.id);
    const labels = closed.get(leftover.threadId) ?? [];
    closed.set(leftover.threadId, [...labels, leftover.label]);
    yield* SubscriptionRef.update(listed, (current) =>
      current.filter((entry) => entry.id !== leftover.id),
    );
  });

  const sample = Effect.fn("AgentLeftovers.sample")(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const elapsedMs = nowMs - (sampledAtMs ?? nowMs);
    sampledAtMs = nowMs;
    const units = yield* readUnits();
    const live = new Set(units.map(({ unit }) => unit.id));
    for (const id of tracked.keys()) if (!live.has(id)) tracked.delete(id);
    for (const [id, kept] of keptUntil) {
      if (!live.has(id) || kept.untilMs <= nowMs) keptUntil.delete(id);
    }
    let sockets: ReadonlyArray<TcpSocket> | undefined;
    const next: Array<Listed> = [];
    for (const { unit, scopeThreadId } of units) {
      const before = tracked.get(unit.id);
      const ticks = new Map(unit.processes.map((process) => [process.pid, process.ticks]));
      const worked = [...ticks].reduce(
        (total, [pid, now]) => total + Math.max(0, now - (before?.ticks.get(pid) ?? 0)),
        0,
      );
      const quiet = before !== undefined && worked * TICK_MS <= elapsedMs * QUIET_CPU_SHARE;
      const quietSinceMs = quiet ? before.quietSinceMs : nowMs;
      tracked.set(unit.id, { ticks, quietSinceMs });
      if (nowMs - quietSinceMs < QUIET_MS || keptUntil.has(unit.id)) continue;
      sockets ??= parseNetTcp(
        `${yield* readText("/proc/self/net/tcp")}\n${yield* readText("/proc/self/net/tcp6")}`,
      );
      const { ports, used } = yield* readPorts(unit, sockets);
      if (used) {
        tracked.set(unit.id, { ticks, quietSinceMs: nowMs });
        continue;
      }
      const threadId = yield* readThread(unit.root.pid, scopeThreadId);
      if (threadId === undefined) continue;
      const { ownerThreadId, done } = yield* readOwner(threadId);
      const leftover = {
        id: unit.id,
        threadId,
        label: processLabel(unit.root.name, yield* readText(`/proc/${unit.root.pid}/cmdline`)),
        memoryBytes: yield* readMemory(unit),
        quietSinceMs,
        ports,
      } satisfies AgentLeftover;
      const closeAfterMs = ports.length > 0 ? SETTLED_SERVER_QUIET_MS : QUIET_MS;
      if (done && nowMs - quietSinceMs >= closeAfterMs && (yield* stop(unit))) {
        yield* Effect.logInfo("Closed what a finished thread left running", {
          threadId,
          label: leftover.label,
          memoryBytes: leftover.memoryBytes,
          quietForMs: nowMs - quietSinceMs,
        });
        yield* forget(leftover);
        continue;
      }
      if (leftover.memoryBytes >= LISTED_MEMORY_BYTES || ports.length > 0) {
        next.push({ ...leftover, ownerThreadId });
      }
    }
    yield* SubscriptionRef.set(listed, next);
  });

  const isShownIn = (threadId: ThreadId) => (leftover: Listed) =>
    leftover.ownerThreadId === threadId || leftover.threadId === threadId;

  const resolve = Effect.fn("AgentLeftovers.resolve")(function* (
    input: AgentLeftoversResolveInput,
  ) {
    const ids = new Set(input.ids);
    const chosen = (yield* SubscriptionRef.get(listed)).filter(
      (leftover) => ids.has(leftover.id) && isShownIn(input.threadId)(leftover),
    );
    if (input.action === "keep") {
      const untilMs = (yield* Clock.currentTimeMillis) + KEEP_MS;
      for (const { id, threadId } of chosen) keptUntil.set(id, { threadId, untilMs });
      yield* SubscriptionRef.update(listed, (current) =>
        current.filter((leftover) => !keptUntil.has(leftover.id)),
      );
      return;
    }
    // Read again: a daemon can have started workers since the last sample.
    const units = new Map((yield* readUnits()).map(({ unit }) => [unit.id, unit]));
    const failed = yield* Effect.filter(
      chosen,
      Effect.fnUntraced(function* (leftover) {
        const unit = units.get(leftover.id);
        if (unit !== undefined && !(yield* stop(unit))) return true;
        yield* forget(leftover);
        return false;
      }),
      { concurrency: 4 },
    );
    if (failed.length > 0) {
      return yield* new AgentLeftoversResolveError({ labels: failed.map(({ label }) => label) });
    }
  }, lock.withPermits(1));

  yield* lock
    .withPermits(1)(sample())
    .pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not look for leftover processes", cause),
      ),
      Effect.repeat(Schedule.spaced(SAMPLE_INTERVAL)),
      Effect.forkScoped,
    );

  const changes: AgentLeftovers["Service"]["changes"] = (threadId) =>
    SubscriptionRef.changes(listed).pipe(
      Stream.map((all) =>
        all.filter(isShownIn(threadId)).map(({ ownerThreadId: _, ...leftover }) => leftover),
      ),
      Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)),
    );

  const isKept: AgentLeftovers["Service"]["isKept"] = Effect.fn("AgentLeftovers.isKept")(
    function* (threadIds) {
      const nowMs = yield* Clock.currentTimeMillis;
      return [...keptUntil.values()].some(
        (kept) => threadIds.has(kept.threadId) && kept.untilMs > nowMs,
      );
    },
  );

  const takeClosed: AgentLeftovers["Service"]["takeClosed"] = Effect.fn(
    "AgentLeftovers.takeClosed",
  )((threadId) =>
    Effect.sync(() => {
      const labels = closed.get(threadId) ?? [];
      closed.delete(threadId);
      return labels;
    }),
  );

  return AgentLeftovers.of({ changes, resolve, isKept, takeClosed });
});

export const layer = Layer.effect(AgentLeftovers, make);

/** What to tell the agent, whose own record still says these run. */
export const closedLeftoversNote = (labels: ReadonlyArray<string>): string =>
  [
    "Note: these processes you had left running were idle, so they were closed. Start again only what you still need:",
    ...labels.slice(-10).map((label) => `- ${label}`),
  ].join("\n");
