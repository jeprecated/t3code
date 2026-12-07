// oxlint-disable t3code/no-untranslated-copy -- fork-only waits copy, English until it is translated
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import type {
  OrchestrationV2ThreadWait,
  OrchestrationV2ThreadWaitKind,
  ScopedThreadRef,
} from "@t3tools/contracts";
import {
  ChevronDownIcon,
  CirclePauseIcon,
  HandIcon,
  MapPinIcon,
  ScanEyeIcon,
  SignpostIcon,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import {
  isWaitResolvePending,
  scheduleWaitResolve,
  usePendingWaitResolves,
  waitResolveKey,
} from "../../threadWaitResolves";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ComposerBanner } from "./ComposerBanner";

/** Icons and colours match the sidebar's thread statuses where a kind has one. */
const WAIT_KINDS: Record<
  OrchestrationV2ThreadWaitKind,
  { readonly label: string; readonly icon: LucideIcon; readonly className: string }
> = {
  decision: {
    label: "Decision",
    icon: SignpostIcon,
    className: "text-indigo-600 dark:text-indigo-300",
  },
  manual_step: { label: "Manual step", icon: HandIcon, className: "text-warning-foreground" },
  blocked: { label: "Blocked", icon: CirclePauseIcon, className: "text-muted-foreground" },
  review: { label: "Review", icon: ScanEyeIcon, className: "text-success-foreground" },
};

/** What the thread's agent declared it waits on from the user, above the composer. */
export function ThreadWaitsStrip(props: {
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string | undefined;
}) {
  const shell = useQuietThreadShell(props.threadRef);
  const pending = usePendingWaitResolves((state) => state.pending);
  const waiting = shell?.waiting ?? null;
  if (shell === null || waiting === null) return null;
  const waits = waiting.items.filter(
    (wait) =>
      !isWaitResolvePending(
        pending,
        waitResolveKey(shell.environmentId, shell.id, wait.id),
        waiting.setAt,
      ),
  );
  if (waits.length === 0) return null;
  return (
    <WaitsStrip
      threadRef={props.threadRef}
      cwd={props.cwd}
      shell={shell}
      setAt={waiting.setAt}
      waits={waits}
    />
  );
}

function WaitsStrip(props: {
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string | undefined;
  readonly shell: EnvironmentThreadShell;
  readonly setAt: string;
  readonly waits: ReadonlyArray<OrchestrationV2ThreadWait>;
}) {
  const { threadRef, shell, waits } = props;
  const canResolve = useAtomValue(
    serverEnvironment.resolveThreadWait.permissionAtom(threadRef.environmentId),
  );
  const working = isThreadWorking(shell);

  const resolve = (wait: OrchestrationV2ThreadWait, note: string | undefined) =>
    scheduleWaitResolve({
      environmentId: threadRef.environmentId,
      threadId: threadRef.threadId,
      threadTitle: shell.title,
      waitId: wait.id,
      setAt: props.setAt,
      note,
    });

  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root
        variant={working ? "default" : "warning"}
        density="comfortable"
        data-chat-composer-collapsed-controls="true"
      >
        <ComposerBanner.Row layout="wrap-actions">
          <ComposerBanner.Icon>
            <HandIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content>
            <span className="font-medium">Waiting on you · {waits.length}</span>
            {working ? (
              <span className="truncate text-muted-foreground">The agent is still working</span>
            ) : null}
          </ComposerBanner.Content>
        </ComposerBanner.Row>
        <ComposerBanner.Children className="grid-cols-[minmax(0,1fr)]">
          {waits.map((wait) => (
            <ThreadWaitCard
              key={wait.id}
              wait={wait}
              cwd={props.cwd}
              threadRef={threadRef}
              canResolve={canResolve}
              onResolve={(note) => resolve(wait, note)}
            />
          ))}
        </ComposerBanner.Children>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

function ThreadWaitCard(props: {
  readonly wait: OrchestrationV2ThreadWait;
  readonly cwd: string | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly canResolve: boolean;
  readonly onResolve: (note: string | undefined) => void;
}) {
  const { wait } = props;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const [detailOpen, setDetailOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const { icon: Icon, label, className } = WAIT_KINDS[wait.kind];
  const done = () => props.onResolve(note);

  return (
    <div className="flex flex-col gap-1 py-0.5">
      <ComposerBanner.Row>
        <ComposerBanner.Icon className={className}>
          <Icon aria-label={label} />
        </ComposerBanner.Icon>
        <ComposerBanner.Content>
          {wait.detail ? (
            <button
              type="button"
              className="line-clamp-2 min-w-0 cursor-pointer text-start hover:text-foreground/80 focus-visible:underline focus-visible:outline-none"
              aria-expanded={detailOpen}
              onClick={() => setDetailOpen((open) => !open)}
            >
              {wait.summary}
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  "ms-1 inline size-3 align-[-2px] text-muted-foreground",
                  !detailOpen && "-rotate-90",
                )}
              />
            </button>
          ) : (
            <span className="line-clamp-2 min-w-0">{wait.summary}</span>
          )}
          {wait.notBefore && Date.parse(wait.notBefore) > nowMs ? (
            <Badge variant="outline" size="sm" className="flex-none">
              {`after ${formatUpcomingTimestamp(wait.notBefore, timestampFormat)}`}
            </Badge>
          ) : null}
        </ComposerBanner.Content>
        <ComposerBanner.Actions className="flex-nowrap">
          <Button
            size="xs"
            variant="outline"
            disabled={!props.canResolve}
            aria-expanded={noteOpen}
            onClick={() => setNoteOpen((open) => !open)}
          >
            Done…
          </Button>
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
      {wait.where || wait.options?.length ? (
        <ComposerBanner.Body className="flex flex-wrap items-center gap-1">
          {wait.where ? (
            <Badge variant="outline" size="sm" className="max-w-full">
              <MapPinIcon aria-hidden />
              <span className="truncate">{wait.where}</span>
            </Badge>
          ) : null}
          {wait.options?.map((option) => (
            <Button
              key={option}
              size="xs"
              variant="outline"
              disabled={!props.canResolve}
              onClick={() => props.onResolve(option)}
            >
              {option}
            </Button>
          ))}
        </ComposerBanner.Body>
      ) : null}
      {detailOpen && wait.detail ? (
        <ComposerBanner.Body>
          <ChatMarkdown text={wait.detail} cwd={props.cwd} threadRef={props.threadRef} />
        </ComposerBanner.Body>
      ) : null}
      {noteOpen ? (
        <ComposerBanner.Body>
          <div className="flex items-center gap-1 pe-1">
            <Input
              size="compact"
              autoFocus
              aria-label="Note for the agent"
              placeholder="Note for the agent (optional)"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setNoteOpen(false);
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                done();
              }}
            />
            <Button size="xs" disabled={!props.canResolve} onClick={done}>
              Done
            </Button>
          </div>
        </ComposerBanner.Body>
      ) : null}
    </div>
  );
}
