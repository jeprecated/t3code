import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  FLOATING_TERMINAL_LAYOUTS,
  resolveFloatingTerminalLayout,
  selectThreadTerminalFloating,
  selectThreadTerminalUiState,
  useTerminalUiStateStore,
} from "./terminalUiStateStore";
import { DEFAULT_THREAD_TERMINAL_ID } from "./types";

const THREAD_ID = ThreadId.make("thread-1");
const THREAD_REF = scopeThreadRef("environment-a" as never, THREAD_ID);
const OTHER_THREAD_REF = scopeThreadRef("environment-b" as never, THREAD_ID);
const layout = () =>
  selectThreadTerminalUiState(
    useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
    THREAD_REF,
  );

describe("terminalUiStateStore actions", () => {
  beforeEach(() => {
    useTerminalUiStateStore.persist.clearStorage();
    useTerminalUiStateStore.setState({
      terminalUiStateByThreadKey: {},
      serverObservationsByThreadKey: {},
      suppressedTerminalIdsByThreadKey: {},
      terminalPlacement: "drawer",
      floatingLayoutId: FLOATING_TERMINAL_LAYOUTS[0].id,
    });
  });

  it("resets to default and clears persisted entry when closing the last terminal", () => {
    const store = useTerminalUiStateStore.getState();
    store.newTerminal(THREAD_REF, "terminal-only");
    store.closeTerminal(THREAD_REF, "terminal-only");

    expect(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey[scopedThreadKey(THREAD_REF)],
    ).toBeUndefined();
    expect(
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        THREAD_REF,
      ).terminalIds,
    ).toEqual([]);
  });

  it("keeps a valid active terminal after closing an active split terminal", () => {
    const store = useTerminalUiStateStore.getState();
    store.splitTerminal(THREAD_REF, "terminal-2");
    store.splitTerminal(THREAD_REF, "terminal-3");
    store.closeTerminal(THREAD_REF, "terminal-3");

    const terminalUiState = selectThreadTerminalUiState(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
      THREAD_REF,
    );
    expect(terminalUiState.activeTerminalId).toBe("terminal-2");
    expect(terminalUiState.terminalIds).toEqual(["terminal-2"]);
    expect(terminalUiState.terminalGroups).toEqual([
      { id: "group-terminal-2", terminalIds: ["terminal-2"] },
    ]);
  });

  it("does not import a closed panel terminal from stale metadata", () => {
    const store = useTerminalUiStateStore.getState();
    store.newTerminal(THREAD_REF, "term-2");
    store.closeTerminal(THREAD_REF, "term-1");

    store.reconcileTerminalIds(THREAD_REF, ["term-1", "term-2"]);

    expect(
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        THREAD_REF,
      ).terminalIds,
    ).toEqual(["term-2"]);

    store.newTerminal(THREAD_REF, "term-1");
    expect(
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        THREAD_REF,
      ).terminalIds,
    ).toEqual(["term-2", "term-1"]);
  });

  it("drops terminals the server stops reporting but keeps ones it has not reported yet", () => {
    const store = useTerminalUiStateStore.getState();
    store.setTerminalOpen(THREAD_REF, true);
    store.newTerminal(THREAD_REF, "term-2");
    store.newTerminal(THREAD_REF, "term-3");
    const terminalIds = () =>
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        THREAD_REF,
      ).terminalIds;

    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID, "term-2"]);
    expect(terminalIds()).toEqual([DEFAULT_THREAD_TERMINAL_ID, "term-2", "term-3"]);

    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID]);
    expect(terminalIds()).toEqual([DEFAULT_THREAD_TERMINAL_ID, "term-3"]);
  });

  it("preserves a vertical split while the terminals reattach to a restarted server", () => {
    const store = useTerminalUiStateStore.getState();
    const firstSnapshot = "manager-1";
    const restartSnapshot = "manager-2";
    store.setTerminalOpen(THREAD_REF, true);
    store.splitTerminalVertical(THREAD_REF, "split");
    const beforeRestart = layout();

    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID, "split"], firstSnapshot);
    store.reconcileTerminalIds(THREAD_REF, [], restartSnapshot);
    expect(layout()).toEqual(beforeRestart);

    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID], restartSnapshot);
    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID, "split"], restartSnapshot);
    expect(layout()).toEqual(beforeRestart);

    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID], restartSnapshot);
    expect(layout().terminalIds).toEqual([DEFAULT_THREAD_TERMINAL_ID]);
  });

  it.each([["unmounts right after the close", false]])(
    "keeps a reopened terminal when the drawer %s",
    (_case, staleReconcile) => {
      const store = useTerminalUiStateStore.getState();
      store.setTerminalOpen(THREAD_REF, true);
      store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID], "manager-1");
      store.closeTerminal(THREAD_REF, DEFAULT_THREAD_TERMINAL_ID);
      if (staleReconcile) {
        store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID], "manager-1");
      }
      // The drawer is gone now, so nothing reconciles the server dropping the terminal.
      store.ensureTerminal(THREAD_REF, DEFAULT_THREAD_TERMINAL_ID, { open: true });
      store.reconcileTerminalIds(THREAD_REF, [], "manager-1");

      expect(layout().terminalOpen).toBe(true);
      expect(layout().terminalIds).toEqual([DEFAULT_THREAD_TERMINAL_ID]);
    },
  );

  it("cycles from the dock through every floating layout and back to the dock", () => {
    const seen = [...FLOATING_TERMINAL_LAYOUTS, null].map(() => {
      useTerminalUiStateStore.getState().cycleTerminalLayout();
      const { terminalPlacement, floatingLayoutId } = useTerminalUiStateStore.getState();
      return terminalPlacement === "drawer" ? "dock" : floatingLayoutId;
    });

    expect(seen).toEqual([...FLOATING_TERMINAL_LAYOUTS.map((layout) => layout.id), "dock"]);
  });

  it("returns to the floating layout it left when the placement is toggled back", () => {
    const store = useTerminalUiStateStore.getState();
    store.cycleTerminalLayout();
    store.cycleTerminalLayout();

    store.toggleTerminalPlacement();
    expect(useTerminalUiStateStore.getState().terminalPlacement).toBe("drawer");
    store.toggleTerminalPlacement();

    expect(useTerminalUiStateStore.getState()).toMatchObject({
      terminalPlacement: "floating",
      floatingLayoutId: "enlarged",
    });
  });

  it("reports a thread's terminal as floating only while it is open in the popover", () => {
    const store = useTerminalUiStateStore.getState();
    store.setTerminalPlacement("floating");
    expect(selectThreadTerminalFloating(useTerminalUiStateStore.getState(), THREAD_REF)).toBe(
      false,
    );

    store.setTerminalOpen(THREAD_REF, true);
    expect(selectThreadTerminalFloating(useTerminalUiStateStore.getState(), THREAD_REF)).toBe(true);
    expect(selectThreadTerminalFloating(useTerminalUiStateStore.getState(), OTHER_THREAD_REF)).toBe(
      false,
    );

    store.setTerminalPlacement("drawer");
    expect(selectThreadTerminalFloating(useTerminalUiStateStore.getState(), THREAD_REF)).toBe(
      false,
    );
  });

  it("keeps cycling from a persisted layout that no longer exists", () => {
    useTerminalUiStateStore.setState({
      terminalPlacement: "floating",
      floatingLayoutId: "removed-layout" as never,
    });
    expect(resolveFloatingTerminalLayout("removed-layout")).toBe(FLOATING_TERMINAL_LAYOUTS[0]);

    useTerminalUiStateStore.getState().cycleTerminalLayout();

    expect(useTerminalUiStateStore.getState().floatingLayoutId).toBe(
      FLOATING_TERMINAL_LAYOUTS[1].id,
    );
  });

  it("carries the placement through a storage migration", () => {
    expect(
      useTerminalUiStateStore.persist.getOptions().migrate?.(
        { terminalPlacement: "floating", floatingLayoutId: "right-half" },
        3,
      ),
    ).toMatchObject({ terminalPlacement: "floating", floatingLayoutId: "right-half" });
  });
});
