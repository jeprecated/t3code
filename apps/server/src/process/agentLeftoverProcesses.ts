export interface ProcStat {
  readonly pid: number;
  readonly name: string;
  readonly state: string;
  readonly parent: number;
  readonly group: number;
  /** User and system time, its own only. */
  readonly ticks: number;
  /** Since boot; with the pid it identifies the process across pid reuse. */
  readonly startTicks: number;
}

/** Reads `/proc/<pid>/stat`, whose name field can hold spaces and parentheses. */
export function parseProcStat(raw: string): ProcStat | null {
  const open = raw.indexOf("(");
  const close = raw.lastIndexOf(")");
  if (open < 0 || close < open) return null;
  const fields = raw.slice(close + 2).split(" ");
  const pid = Number(raw.slice(0, open));
  const [parent, group, user, system, startTicks] = [1, 2, 11, 12, 19].map((index) =>
    Number(fields[index]),
  );
  if (![pid, parent, group, user, system, startTicks].every(Number.isInteger)) return null;
  return {
    pid,
    name: raw.slice(open + 1, close),
    state: fields[0]!,
    parent: parent!,
    group: group!,
    ticks: user! + system!,
    startTicks: startTicks!,
  };
}

export interface AgentUnit {
  readonly id: string;
  readonly root: ProcStat;
  /** The root, its descendants and whatever else was detached with it. */
  readonly processes: ReadonlyArray<ProcStat>;
}

/**
 * The jobs in one agent scope that no command of the agent runs any more. A daemonized process, or
 * one whose shell exited, is adopted by a process outside the scope. The scope's oldest process is
 * the agent itself, which looks the same once the helper that launched it has been replaced.
 */
export function detachedUnits(
  scope: ReadonlyArray<ProcStat>,
  launcherPids: ReadonlySet<number>,
): ReadonlyArray<AgentUnit> {
  const processes = scope.filter((process) => process.state !== "Z");
  const agent = processes.reduce<ProcStat | undefined>(
    (oldest, process) =>
      oldest === undefined ||
      process.startTicks < oldest.startTicks ||
      (process.startTicks === oldest.startTicks && process.pid < oldest.pid)
        ? process
        : oldest,
    undefined,
  );
  const pids = new Set(processes.map(({ pid }) => pid));
  const children = Map.groupBy(processes, ({ parent }) => parent);
  const roots = processes.filter(
    (process) =>
      process !== agent && !pids.has(process.parent) && !launcherPids.has(process.parent),
  );
  return [...Map.groupBy(roots, ({ group }) => group).values()].map((members) => {
    const root = members.toSorted((left, right) => left.startTicks - right.startTicks)[0]!;
    const unit: Array<ProcStat> = [];
    const queue = [...members];
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      unit.push(next);
      queue.push(...(children.get(next.pid) ?? []));
    }
    return { id: `${root.pid}-${root.startTicks}`, root, processes: unit };
  });
}

export interface TcpSocket {
  readonly localPort: number;
  readonly remotePort: number;
  readonly listening: boolean;
  /** "0" once the owner closed it, as in TIME_WAIT. */
  readonly inode: string;
}

/** Reads `/proc/net/tcp` and `tcp6`. */
export function parseNetTcp(raw: string): ReadonlyArray<TcpSocket> {
  return raw.split("\n").flatMap((line) => {
    const fields = line.trim().split(/\s+/);
    const localPort = Number.parseInt(fields[1]?.split(":")[1] ?? "", 16);
    const remotePort = Number.parseInt(fields[2]?.split(":")[1] ?? "", 16);
    const inode = fields[9];
    return Number.isInteger(localPort) && Number.isInteger(remotePort) && inode !== undefined
      ? [{ localPort, remotePort, listening: fields[3] === "0A", inode }]
      : [];
  });
}

export const listeningPorts = (
  sockets: ReadonlyArray<TcpSocket>,
  inodes: ReadonlySet<string>,
): ReadonlyArray<number> => [
  ...new Set(
    sockets.flatMap((socket) =>
      socket.listening && inodes.has(socket.inode) ? [socket.localPort] : [],
    ),
  ),
];

/**
 * Ports something other than the unit itself is connected to. A request that ended in the last
 * minute still counts, since its socket lingers.
 */
export function externallyUsedPorts(
  sockets: ReadonlyArray<TcpSocket>,
  inodes: ReadonlySet<string>,
  ports: ReadonlyArray<number>,
): ReadonlyArray<number> {
  const connections = sockets.filter((socket) => !socket.listening);
  const own = new Set(
    connections.flatMap((socket) =>
      inodes.has(socket.inode) ? [`${socket.localPort}>${socket.remotePort}`] : [],
    ),
  );
  return ports.filter((port) =>
    connections.some(
      (socket) =>
        (socket.localPort === port && !own.has(`${socket.remotePort}>${port}`)) ||
        (socket.remotePort === port && !own.has(`${socket.localPort}>${port}`)),
    ),
  );
}

const MAX_LABEL_LENGTH = 60;
const INTERPRETERS = /^(?:node|bun|deno|python[\d.]*|ruby|perl|sh|bash|zsh)$/;
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** A short name for a command. Its arguments can hold secrets, so at most the program shows. */
export function processLabel(name: string, cmdline: string): string {
  const args = cmdline.split("\0").filter((arg) => arg.length > 0);
  const program = baseName(args[0] ?? "").trim() || name.trim() || "process";
  let label = program;
  if (program === "java") {
    // -cp and -classpath are the only JVM options that take the next argument.
    const main = args.find(
      (arg, index) =>
        index > 0 && !arg.startsWith("-") && !/^-(?:cp|classpath)$/.test(args[index - 1]!),
    );
    if (main !== undefined && /^[\w.$]+$/.test(main)) label = main.slice(main.lastIndexOf(".") + 1);
  } else if (INTERPRETERS.test(program)) {
    const script = args[1];
    if (script !== undefined && /^[\w@./+-]+$/.test(script) && !script.startsWith("-")) {
      label = `${program} ${baseName(script)}`;
    }
  }
  return label.slice(0, MAX_LABEL_LENGTH);
}
