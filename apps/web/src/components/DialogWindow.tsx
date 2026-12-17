import { Fragment, type ReactNode, useEffect, useEffectEvent, useState } from "react";

import { OwnerWindowContext } from "../lib/ownerWindow";
import { useThreadPopoutStore, useWorkingThreadPopout } from "../threadPopoutStore";
import { PortalContainerContext } from "./ui/portal-container";

/**
 * A dialog hosted once at the root opens in the window the user is working in, and stays there
 * until it opens again: following the user to another window would move a live question and
 * drop what they typed. `onWindowClosed` cancels the dialog when its window closes first.
 */
export function DialogWindow(props: {
  /** Leave out for a dialog that is mounted only while it is open. */
  readonly open?: boolean;
  /** Changing this while `open` is true re-pins the dialog to the currently active window. */
  readonly reopenKey?: number;
  readonly onWindowClosed: () => void;
  readonly children: ReactNode;
}) {
  const { open = true, reopenKey } = props;
  const working = useWorkingThreadPopout();
  // The window of the latest opening; `popout` is undefined for the main window.
  const [pin, setPin] = useState({ open, reopenKey, popout: working, windowsClosed: 0 });
  const windowClosed = useThreadPopoutStore(
    (state) =>
      pin.popout !== undefined &&
      !state.popouts.some((entry) => entry.window === pin.popout!.window),
  );
  if (windowClosed) {
    // What is left of the dialog is in a window that is gone, and the new key below drops it. A
    // dialog that is still open, such as the next queued confirmation, opens again here.
    setPin({
      open,
      reopenKey,
      popout: open ? working : undefined,
      windowsClosed: pin.windowsClosed + 1,
    });
  } else if (open !== pin.open || (open && reopenKey !== pin.reopenKey)) {
    setPin({ ...pin, open, reopenKey, popout: open ? working : pin.popout });
  }
  const { popout } = pin;

  const cancel = useEffectEvent(props.onWindowClosed);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the pop-out store to cancel the dialog when the native window it is drawn in closes
  useEffect(() => {
    if (!open || popout === undefined) return;
    const cancelIfClosed = () => {
      if (
        !useThreadPopoutStore.getState().popouts.some((entry) => entry.window === popout.window)
      ) {
        cancel();
      }
    };
    cancelIfClosed();
    return useThreadPopoutStore.subscribe(cancelIfClosed);
  }, [open, popout]);

  return (
    <OwnerWindowContext value={popout?.window ?? null}>
      <PortalContainerContext value={popout?.popups}>
        <Fragment key={pin.windowsClosed}>{props.children}</Fragment>
      </PortalContainerContext>
    </OwnerWindowContext>
  );
}
