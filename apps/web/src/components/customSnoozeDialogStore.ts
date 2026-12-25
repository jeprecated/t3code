import { create } from "zustand";

export type SnoozeChoice = { readonly snoozedUntil: string };
export type CustomSnoozeTarget = "thread" | "window";
type Request = {
  readonly target: CustomSnoozeTarget;
  readonly resolve: (choice: SnoozeChoice | null) => void;
};

export const useCustomSnoozeRequest = create<{ request: Request | null }>(() => ({
  request: null,
}));

export function requestCustomSnooze(options?: {
  readonly target?: CustomSnoozeTarget;
}): Promise<SnoozeChoice | null> {
  useCustomSnoozeRequest.getState().request?.resolve(null);
  return new Promise((resolve) =>
    useCustomSnoozeRequest.setState({
      request: { target: options?.target ?? "thread", resolve },
    }),
  );
}

export function finishCustomSnooze(choice: SnoozeChoice | null) {
  const request = useCustomSnoozeRequest.getState().request;
  useCustomSnoozeRequest.setState({ request: null });
  request?.resolve(choice);
}
