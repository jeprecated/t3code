import { describe, expect, it } from "vite-plus/test";

import {
  detachedUnits,
  externallyUsedPorts,
  listeningPorts,
  parseNetTcp,
  parseProcStat,
  processLabel,
  type ProcStat,
} from "./agentLeftoverProcesses.ts";

const SERVER = 100;
const SERVICE_MANAGER = 2;

const process = (
  pid: number,
  parent: number,
  startTicks: number,
  overrides: Partial<ProcStat> = {},
): ProcStat => ({
  pid,
  name: "node",
  state: "S",
  parent,
  group: pid,
  ticks: 0,
  startTicks,
  ...overrides,
});

const unitPids = (scope: ReadonlyArray<ProcStat>) =>
  detachedUnits(scope, new Set([SERVER])).map((unit) =>
    unit.processes.map(({ pid }) => pid).toSorted((left, right) => left - right),
  );

describe("detachedUnits", () => {
  it("leaves the agent and everything its commands still run alone", () => {
    const agent = process(200, SERVER, 1);
    const scope = [
      agent,
      process(210, 200, 5), // a tracked background command
      process(211, 210, 6), // the dev server it runs
      process(300, SERVICE_MANAGER, 7), // a build daemon that detached itself
      process(301, 300, 8), // its compiler
      process(400, SERVICE_MANAGER, 9, { group: 400 }), // `a | b &` after its shell exited
      process(401, SERVICE_MANAGER, 9, { group: 400 }),
      process(500, SERVICE_MANAGER, 9, { state: "Z" }),
    ];
    expect(unitPids(scope)).toEqual([
      [300, 301],
      [400, 401],
    ]);
    // The helper that launched the agent died, so the agent looks adopted too.
    expect(unitPids([{ ...agent, parent: SERVICE_MANAGER }, ...scope.slice(1)])).toEqual([
      [300, 301],
      [400, 401],
    ]);
  });
});

describe("externallyUsedPorts", () => {
  const row = (local: string, remote: string, state: string, inode: string) =>
    `   0: ${local} ${remote} ${state} 00000000:00000000 00:00000000 00000000 1000 0 ${inode} 1`;
  const listener = row("0100007F:1F90", "00000000:0000", "0A", "11");
  const used = (...rows: ReadonlyArray<string>) => {
    const sockets = parseNetTcp(["  sl  local_address", listener, ...rows].join("\n"));
    const inodes = new Set(["11", "12", "13"]);
    const ports = listeningPorts(sockets, inodes);
    expect(ports).toEqual([8080]);
    return externallyUsedPorts(sockets, inodes, ports);
  };

  it("counts someone else's connection, not the server's own workers", () => {
    expect(used()).toEqual([]);
    const accepted = row("0100007F:1F90", "0100007F:C350", "01", "12");
    const client = (inode: string) => row("0100007F:C350", "0100007F:1F90", "01", inode);
    expect(used(accepted, client("13"))).toEqual([]);
    expect(used(accepted, client("99"))).toEqual([8080]);
    // A page that just loaded and closed its connection.
    expect(used(row("0100007F:1F90", "0100007F:C351", "06", "0"))).toEqual([8080]);
  });
});

it("reads a stat line whose name holds spaces and parentheses", () => {
  expect(
    parseProcStat("42 (tmux: (server)) S 2 42 42 0 -1 4194304 1 0 0 0 7 3 0 0 20 0 1 0 987 0 0"),
  ).toEqual({
    pid: 42,
    name: "tmux: (server)",
    state: "S",
    parent: 2,
    group: 42,
    ticks: 10,
    startTicks: 987,
  });
});

it("names a command without its arguments, which can hold secrets", () => {
  const label = (...args: ReadonlyArray<string>) => processLabel("x", `${args.join("\0")}\0`);
  expect(
    label(
      "/jdk/bin/java",
      "-Xmx4g",
      "-cp",
      "/g/a.jar",
      "org.gradle.bootstrap.GradleDaemon",
      "8.14",
    ),
  ).toBe("GradleDaemon");
  expect(label("/bin/node", "/repo/cli.js", "--token=abc")).toBe("node cli.js");
  expect(label("bash", "-c", "curl -H 'Authorization: abc'")).toBe("bash");
  expect(label("adb", "-L", "tcp:5037")).toBe("adb");
});
