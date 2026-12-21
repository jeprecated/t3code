import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { MessageSquareIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { sortThreads } from "@t3tools/client-runtime/state/thread-sort";
import {
  useDelegatedUnderParent,
  useServerConfigs,
  useVisibleThreadShells,
} from "~/state/entities";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "~/state/olderSettledShelf";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { revealGroupPopout, revealThreadPopout } from "~/threadPopoutStore";
import { buildThreadRouteParams } from "~/threadRoutes";

import { type CommandPaletteActionItem, ITEM_ICON_CLASS } from "./CommandPalette.logic";
import { CommandPaletteContent } from "./CommandPaletteContent";
import { useProjectLookups } from "./CommandPaletteLookups";
import { CommandPaletteResults } from "./CommandPaletteResults";
import { ThreadCommandSubtitle } from "./ThreadCommandSubtitle";
import { ThreadRowLeadingStatus, ThreadRowTrailingStatus } from "./ThreadStatusIndicators";
import { rankThreadSwitcherThreads, threadSwitcherOlderSettledShelf } from "./ThreadSwitcher.logic";
import { Kbd, KbdGroup } from "./ui/kbd";

const NO_LISTED_THREADS: ReadonlyArray<never> = [];

export function ThreadSwitcher(props: { readonly setOpen: (open: boolean) => void }) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [includeSettled, setIncludeSettled] = useState(false);
  const [highlightedItemValue, setHighlightedItemValue] = useState<string | null>(null);
  const [now] = useState(() => new Date().toISOString());
  const threads = useVisibleThreadShells();
  const serverConfigs = useServerConfigs();
  // Mounts every older settled thread, which shells leave out, into the shells while settled
  // threads show, so the ranking below sees every thread.
  const olderSettled = useOlderSettledShelf(
    threadSwitcherOlderSettledShelf([...serverConfigs.keys()], includeSettled),
  );
  useOlderSettledShelfGrowth(olderSettled, NO_LISTED_THREADS);
  const { projectByKey, projectIconFallbacksByKey } = useProjectLookups();
  const delegatedUnderParent = useDelegatedUnderParent();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const sortOrder = useClientSettings((settings) => settings.sidebarThreadSortOrder);
  const routeTarget = useThreadRouteTarget();
  const currentThreadKey =
    routeTarget?.kind === "server"
      ? `${routeTarget.threadRef.environmentId}:${routeTarget.threadRef.threadId}`
      : null;

  const ranked = rankThreadSwitcherThreads(sortThreads(threads, sortOrder), {
    query,
    includeSettled,
    now,
    currentThreadKey,
    delegatedUnderParent,
    repoOf: (thread) =>
      projectByKey.get(`${thread.environmentId}:${thread.projectId}`)?.title ?? null,
  });

  const items: CommandPaletteActionItem[] = ranked.map((thread) => {
    const threadKey = `${thread.environmentId}:${thread.id}`;
    const projectKey = `${thread.environmentId}:${thread.projectId}`;
    const project = projectByKey.get(projectKey) ?? null;
    return {
      kind: "action",
      value: `thread:${threadKey}`,
      searchTerms: [],
      title: thread.title,
      description: (
        <ThreadCommandSubtitle
          project={project}
          projectIconFallbacks={projectIconFallbacksByKey.get(projectKey) ?? []}
          projectTitle={project?.title ?? null}
          branch={thread.branch}
          worktreePath={thread.worktreePath}
          isCurrent={threadKey === currentThreadKey}
          variant="favicon-workspace"
        />
      ),
      titleLeadingContent: <ThreadRowLeadingStatus thread={thread} />,
      titleTrailingContent: <ThreadRowTrailingStatus thread={thread} />,
      timestamp: formatRelativeTimeLabel(
        thread.latestUserMessageAt ?? thread.updatedAt ?? thread.createdAt,
        messages,
      ),
      icon: <MessageSquareIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        const ref = scopeThreadRef(thread.environmentId, thread.id);
        if (revealThreadPopout(ref)) return;
        if (
          thread.group &&
          revealGroupPopout(thread.group.id, { kind: "server", threadRef: ref })
        ) {
          return;
        }
        await navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(ref),
        });
      },
    };
  });

  const emptyStateMessage =
    query.trim().length > 0
      ? includeSettled
        ? olderSettled.loading
          ? gt`Loading older threads…`
          : gt`No matching threads.`
        : gt`No matching active threads. Press Tab to include settled threads.`
      : includeSettled
        ? gt`No threads.`
        : gt`No active threads. Press Tab to include settled threads.`;

  return (
    <CommandPaletteContent
      aria-label={gt`Switch thread`}
      autoHighlight="always"
      footerActionLabel={gt`Open thread`}
      footerTrailing={
        <KbdGroup>
          <Kbd>Tab</Kbd>
          <span>{includeSettled ? gt`Hide settled` : gt`Show settled`}</span>
        </KbdGroup>
      }
      inputProps={{
        placeholder: includeSettled ? gt`Search all threads…` : gt`Search active threads…`,
        onKeyDown: (event) => {
          if (
            event.key !== "Tab" ||
            event.shiftKey ||
            event.ctrlKey ||
            event.altKey ||
            event.metaKey
          ) {
            return;
          }
          (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
          event.preventDefault();
          setHighlightedItemValue(null);
          setIncludeSettled((current) => !current);
        },
      }}
      mode="none"
      onItemHighlighted={(value) => {
        setHighlightedItemValue(typeof value === "string" ? value : null);
      }}
      onValueChange={(value) => {
        setHighlightedItemValue(null);
        setQuery(value);
      }}
      panelSize="tall-list"
      testId="thread-switcher"
      value={query}
    >
      <CommandPaletteResults
        groups={
          items.length > 0
            ? [
                {
                  value: "threads",
                  label: includeSettled ? gt`All threads` : gt`Active threads`,
                  items,
                },
              ]
            : []
        }
        highlightedItemValue={highlightedItemValue}
        isActionsOnly={false}
        keybindings={keybindings}
        onExecuteItem={(item) => {
          if (item.kind !== "action") return;
          props.setOpen(false);
          void item.run();
        }}
        emptyStateMessage={emptyStateMessage}
      />
    </CommandPaletteContent>
  );
}
