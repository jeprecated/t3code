import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  deriveThreadListShelves,
  partitionThreadList,
} from "@t3tools/client-runtime/state/thread-list";
import { createInboxReturnTracker } from "@t3tools/client-runtime/state/thread-inbox";
import {
  canSnooze,
  effectiveSnoozed,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import {
  AuthOrchestrationOperateScope,
  type ContextMenuSource,
  type EnvironmentId,
  type ProjectIconColor,
  type ScopedProjectRef,
  type ScopedThreadRef,
  type ThreadGroup,
  type ThreadId,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useRouter } from "@tanstack/react-router";
import { T, msg, part, plural, useGT, useMessages, type M } from "gt-react";
import {
  AlarmClockOffIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  ClockIcon,
  EllipsisIcon,
  ListTreeIcon,
  MoonIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  SquareArrowDownLeftIcon,
  SquareArrowOutUpRightIcon,
  SquarePenIcon,
  Undo2Icon,
  UngroupIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";

import { registerAdvanceToNextThread } from "../advanceToNextThread";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import { useComposerDraftStore, type DraftId } from "../composerDraftStore";
import { isElectron } from "../env";
import { configuredHostedAppUrl } from "../hostedPairing";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../keybindings";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { useClientSettings } from "../hooks/useSettings";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  canTurnThreadIntoProject,
  useMarkThreadVisited,
  useThreadActions,
} from "../hooks/useThreadActions";
import { copyThreadReference } from "../lib/copyThreadReference";
import { discardComposerDraft } from "../lib/discardComposerDraft";
import { observeResize } from "../lib/observeResize";
import { useOwnerWindow } from "../lib/ownerWindow";
import { attachSidebarTree } from "../lib/sidebarTree";
import { cn } from "../lib/utils";
import { readLocalApi } from "../localApi";
import { groupIconColor, projectIconTintClassName } from "../projectIconColors";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { registerSettleAndAdvance, registerSnoozeAndAdvance } from "../settleAndAdvance";
import {
  blockConfirmationShortcut,
  isInsideKeybindingCapture,
  registerCommands,
} from "../shortcuts/dispatcher";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";
import {
  readEnvironmentThreadGroupsEnabled,
  readThreadOwnerGroup,
  readThreadShell,
  readThreadShells,
  useDelegatedUnderParent,
} from "../state/entities";
import { useConnectedEnvironmentIds, useEnvironmentMachines } from "../state/environments";
import { primaryServerKeybindingsAtom } from "../state/server";
import { readEnvironmentScope } from "../state/session";
import { openThreadHandoffDialog, readCanMoveThreads } from "../state/threadHandoff";
import { canMoveThreadWorkspace, openThreadWorkspaceDialog } from "../state/threadWorkspace";
import { environmentThreadShells, threadEnvironment } from "../state/threads";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import { textDirection } from "../textDirection";
import { popOutThread, returnThreadToMainWindow } from "../threadPopoutActions";
import {
  cycleGroupPopoutRecentTarget,
  findGroupPopoutByKey,
  isSingleThreadPoppedOut,
  navigateGroupPopoutHistory,
  threadPopoutsSupported,
  useThreadPopoutStore,
  type GroupPopoutTarget,
} from "../threadPopoutStore";
import { requestCustomSnooze } from "./customSnoozeDialogStore";
import { openGuestShareDialog } from "./chat/guestShareDialogState";
import { canShareWithGuestAtom } from "./chat/guestShareAvailability";
import {
  COMPOSER_THREAD_CONTEXT_DRAG_TYPE,
  encodeThreadContextDragPayload,
} from "./chat/composerMentionDrag";
import { ThreadGroupIcon } from "./ProjectFavicon";
import {
  isSidebarNestedLinkClick,
  lastSidebarJumpThread,
  resolveAdjacentThreadId,
  shouldNavigateAfterThreadPark,
  threadGroupDestinations,
  threadShortcutContext,
  useSnoozeWakeClock,
  useThreadJumpHintsVisible,
  type SidebarSection,
  type ThreadGroupDestination,
} from "./Sidebar.logic";
import { pickSnoozePreset, resolveSnoozePresets, type SnoozePreset } from "./Sidebar.snooze";
import { type SidebarRouteReveal, useActiveRowReveal } from "./sidebar/routeReveal";
import {
  SidebarDraftBlock,
  useDraftTerminalLabels,
  useSidebarDrafts,
} from "./sidebar/SidebarDraftBlock";
import { resolveSidebarRowLayout } from "./sidebar/sidebarRowLayout";
import {
  SidebarThreadRow,
  type SidebarProviderEntry,
  type SidebarSweepAction,
} from "./sidebar/SidebarThreadRow";
import { useSidebarLookups } from "./sidebar/useSidebarLookups";
import {
  buildDraftActionMenuItems,
  buildSidebarThreadMenuItems,
  canMarkLatestRunUnread,
  isThreadTriageAction,
  threadActionRequiresOperate,
} from "./threadActionMenu.logic";
import { openThreadGroupDialog, ungrouped, useSetThreadGroups } from "./ThreadGroupDialog";
import { titleRegenerationToast } from "./threadTitleRegenerationToast";
import { Button } from "./ui/button";
import { CollapsibleSectionHeader } from "./ui/collapsible-section-header";
import {
  Menu,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "./ui/menu";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebarMobile,
} from "./ui/sidebar";
import { stackedThreadToast, toastManager } from "./ui/toast";

const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map();
const EMPTY_DRAFT_IDS: readonly DraftId[] = [];
const NOOP_ACTION_SWEEP = (
  _threadRef: ScopedThreadRef,
  _action: SidebarSweepAction,
  _event: PointerEvent,
) => {};
const NEVER_OPEN_PR_IN_RIGHT_PANEL = () => false;

export interface AvailablePopoutGroup {
  readonly group: ThreadGroup;
  readonly memberCount: number;
  readonly sourceWindowLabel: string | null;
}

function threadShellKey(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

function canOperateThreads(
  threads: ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId">>,
  triage = false,
): boolean {
  return threads.every((thread) =>
    triage
      ? threadTriagePermitted(thread.environmentId)
      : readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
  );
}

function checkThreadOperations(
  threads: ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId">>,
  triage: boolean,
  m: M,
): boolean {
  if (canOperateThreads(threads, triage)) return true;
  toastManager.add({
    type: "error",
    title: m(msg("Thread action unavailable")),
    description: m(msg("This connection cannot change one or more selected threads.")),
  });
  return false;
}

function reportBulkFailure(
  results: ReadonlyArray<AtomCommandResult<unknown, unknown>>,
  title: string,
  m: M,
): void {
  const failed = results.find(
    (result) => result._tag === "Failure" && !isAtomCommandInterrupted(result),
  );
  if (!failed || failed._tag !== "Failure") return;
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description:
        thrownErrorMessage(squashAtomCommandFailure(failed), m) ?? m(msg("An error occurred.")),
    }),
  );
}

function partitionGroupMembers(input: {
  readonly members: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly clockKey: string;
  readonly ignoreGroups?: boolean | undefined;
  readonly workingShelfEnabled?: boolean | undefined;
  readonly isWorking?: ((thread: EnvironmentThreadShell) => boolean) | undefined;
  readonly inboxReturnAt?: ((thread: EnvironmentThreadShell) => number | undefined) | undefined;
}) {
  void input.clockKey;
  const now = new Date().toISOString();
  const partition = partitionThreadList({
    threads: input.members,
    now,
    delegatedUnderParent: input.delegatedUnderParent,
    snoozeEnvironmentIds: input.serverConfigs,
    settlementEnvironmentIds: input.serverConfigs,
    workingShelfEnabled: input.workingShelfEnabled === true,
    ignoreGroups: input.ignoreGroups === true,
    isWorking: input.isWorking,
    inboxReturnAt: input.inboxReturnAt,
  });
  return { ...partition, now };
}

function GroupByToggleButton(props: {
  readonly groupByGroups: boolean;
  readonly shortcutLabel: string | null;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const { groupByGroups, shortcutLabel, onToggle } = props;
  const label = groupByGroups ? gt`Show flat thread list` : gt`Group by thread group`;
  const tooltip = shortcutLabel
    ? groupByGroups
      ? gt`Show flat thread list (${{ shortcut: shortcutLabel }})`
      : gt`Group by thread group (${{ shortcut: shortcutLabel }})`
    : label;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-sm"
          variant={groupByGroups ? "secondary" : "ghost-muted"}
          aria-pressed={groupByGroups}
          aria-label={label}
          onClick={onToggle}
        >
          <ListTreeIcon />
        </Button>
      }
      label={tooltip}
      side="bottom"
    />
  );
}

function AddGroupMenuButton(props: {
  readonly availableGroups: readonly AvailablePopoutGroup[];
  readonly onAddGroup: (group: ThreadGroup) => void;
}) {
  const gt = useGT();
  const { availableGroups, onAddGroup } = props;
  return (
    <Menu>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <Button size="icon-sm" variant="ghost-muted" aria-label={gt`Add group to window`} />
            }
          >
            <PlusIcon />
          </MenuTrigger>
        }
        label={gt`Add group to window`}
        side="bottom"
      />
      <MenuPopup align="end">
        {availableGroups.length === 0 ? (
          <MenuItem disabled>
            <T>No other groups</T>
          </MenuItem>
        ) : (
          availableGroups.map(({ group, memberCount, sourceWindowLabel }) => (
            <MenuItem key={group.id} onClick={() => onAddGroup(group)}>
              {group.icon ? (
                <ThreadGroupIcon icon={group.icon} className="size-4 shrink-0" />
              ) : null}
              <span className="min-w-0 flex-1 truncate" dir={textDirection(group.name)}>
                {group.name}
              </span>
              <MenuItemDetail>
                <span className="inline-flex items-center gap-1 tabular-nums">
                  {sourceWindowLabel !== null ? (
                    <>
                      <SquareArrowOutUpRightIcon aria-hidden className="size-3 shrink-0" />
                      <span>
                        {sourceWindowLabel === group.name
                          ? gt`Move from window`
                          : gt`Move from ${{ window: sourceWindowLabel }}`}
                      </span>
                      <span aria-hidden>·</span>
                    </>
                  ) : null}
                  {memberCount}
                </span>
              </MenuItemDetail>
            </MenuItem>
          ))
        )}
      </MenuPopup>
    </Menu>
  );
}

function SnoozeWindowMenuItems(props: {
  readonly presets: readonly SnoozePreset[];
  readonly timestampFormat: TimestampFormat;
  readonly environmentId: EnvironmentId | null;
  readonly onSnoozeWindow: (snoozedUntil?: string | null) => void;
}) {
  const { presets, timestampFormat, environmentId, onSnoozeWindow } = props;
  const messages = useMessages();
  return (
    <>
      <MenuItem onClick={() => onSnoozeWindow(null)}>
        <MoonIcon />
        <T>Until I open it</T>
      </MenuItem>
      {presets.length > 0 ? <MenuSeparator /> : null}
      {presets.map((preset) => (
        <MenuItem
          key={preset.id}
          onClick={() => {
            const choice = pickSnoozePreset(
              presets,
              preset.id,
              timestampFormat,
              environmentId,
              messages,
              "window",
            );
            if (choice) onSnoozeWindow(choice.snoozedUntil);
          }}
        >
          {preset.label}
          <MenuItemDetail>{preset.whenLabel}</MenuItemDetail>
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem
        onClick={async () => {
          const choice = await requestCustomSnooze({ target: "window" });
          if (choice) onSnoozeWindow(choice.snoozedUntil);
        }}
      >
        <T>Custom…</T>
      </MenuItem>
    </>
  );
}

function GroupActionsMenu(props: {
  readonly group: ThreadGroup;
  readonly groupMembers: readonly EnvironmentThreadShell[];
  readonly pinnedThreads: readonly EnvironmentThreadShell[];
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly snoozedThreads: readonly EnvironmentThreadShell[];
  readonly settledThreads: readonly EnvironmentThreadShell[];
  readonly destinations: readonly ThreadGroupDestination[];
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly timestampFormat: TimestampFormat;
  readonly preciseNow: string;
  readonly buttonSize: "icon-xs" | "icon-sm";
  readonly showNewThreadInMenu: boolean;
  readonly sidebarActionForId?: string | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly onNewThread: (group: ThreadGroup, projectRef: ScopedProjectRef) => void;
  readonly onSnoozeWindow?: ((snoozedUntil?: string | null) => void) | undefined;
  readonly onReturnGroup: () => void;
  readonly onTogglePin: (
    group: ThreadGroup,
    pinnedMembers: readonly EnvironmentThreadShell[],
    pinTargets: readonly EnvironmentThreadShell[],
  ) => void;
  readonly onToggleSettle: (
    groupMembers: readonly EnvironmentThreadShell[],
    allSettled: boolean,
  ) => void;
  readonly onSnooze: (
    groupMembers: readonly EnvironmentThreadShell[],
    choice: Pick<SnoozePreset, "snoozedUntil">,
  ) => void;
  readonly onWake: (snoozedMembers: readonly EnvironmentThreadShell[]) => void;
}) {
  const {
    group,
    groupMembers,
    pinnedThreads,
    activeThreads,
    snoozedThreads,
    settledThreads,
    destinations,
    serverConfigs,
    timestampFormat,
    preciseNow,
    buttonSize,
    showNewThreadInMenu,
    sidebarActionForId,
    onOpenChange,
    onNewThread,
    onSnoozeWindow,
    onReturnGroup,
    onTogglePin,
    onToggleSettle,
    onSnooze,
    onWake,
  } = props;
  const gt = useGT();
  const messages = useMessages();
  const [menuOpen, setMenuOpen] = useState(false);
  const [snoozePresets, setSnoozePresets] = useState<readonly SnoozePreset[]>([]);

  const pinnedMembers = groupMembers.filter((thread) => thread.pinnedAt != null);
  const allSettled = groupMembers.length > 0 && settledThreads.length === groupMembers.length;
  const allSnoozed = groupMembers.length > 0 && snoozedThreads.length === groupMembers.length;
  const groupIsPinned = pinnedMembers.length > 0;
  const pinTargets = groupIsPinned ? pinnedMembers : [...pinnedThreads, ...activeThreads];
  const canPinGroup =
    !allSettled &&
    !allSnoozed &&
    pinTargets.length > 0 &&
    pinTargets.every((member) => serverConfigs.has(member.environmentId)) &&
    canOperateThreads(pinTargets);
  const canSettleGroup = groupMembers.length > 0 && canOperateThreads(groupMembers, true);
  const canEditGroup = groupMembers.length > 0 && canOperateThreads(groupMembers);

  return (
    <Menu
      open={menuOpen}
      onOpenChange={(open) => {
        if (open) {
          setSnoozePresets(
            resolveSnoozePresets(
              new Date(),
              timestampFormat,
              groupMembers[0]?.environmentId ?? null,
              messages,
            ),
          );
        }
        setMenuOpen(open);
        onOpenChange?.(open);
      }}
    >
      <MenuTrigger
        render={
          <Button
            data-sidebar-action-for={sidebarActionForId}
            size={buttonSize}
            variant="ghost-muted"
            aria-label={gt`Group actions for ${{ name: group.name }}`}
          />
        }
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        {showNewThreadInMenu ? (
          destinations.length > 1 ? (
            <MenuSub>
              <MenuSubTrigger>
                <SquarePenIcon />
                <T>New thread in group</T>
              </MenuSubTrigger>
              <MenuSubPopup>
                {destinations.map(({ projectRef, projectLabel, environmentLabel }) => (
                  <MenuItem
                    key={`${projectRef.environmentId}:${projectRef.projectId}`}
                    onClick={() => onNewThread(group, projectRef)}
                  >
                    {projectLabel}
                    {environmentLabel ? <MenuItemDetail>{environmentLabel}</MenuItemDetail> : null}
                  </MenuItem>
                ))}
              </MenuSubPopup>
            </MenuSub>
          ) : (
            <MenuItem
              disabled={destinations.length === 0}
              onClick={() => {
                const [destination] = destinations;
                if (destination) onNewThread(group, destination.projectRef);
              }}
            >
              <SquarePenIcon />
              <T>New thread in group</T>
            </MenuItem>
          )
        ) : null}
        {onSnoozeWindow ? (
          <MenuSub>
            <MenuSubTrigger>
              <MoonIcon />
              <T>Snooze window</T>
            </MenuSubTrigger>
            <MenuSubPopup>
              <SnoozeWindowMenuItems
                presets={snoozePresets}
                timestampFormat={timestampFormat}
                environmentId={groupMembers[0]?.environmentId ?? null}
                onSnoozeWindow={onSnoozeWindow}
              />
            </MenuSubPopup>
          </MenuSub>
        ) : null}
        <MenuItem onClick={onReturnGroup}>
          <SquareArrowDownLeftIcon />
          <T>Return to main window</T>
        </MenuItem>
        <MenuSeparator />
        {!allSettled && !allSnoozed ? (
          <MenuItem
            disabled={!canPinGroup}
            onClick={() => onTogglePin(group, pinnedMembers, pinTargets)}
          >
            {groupIsPinned ? <PinOffIcon /> : <PinIcon />}
            {groupIsPinned ? <T>Unpin group</T> : <T>Pin group</T>}
          </MenuItem>
        ) : null}
        <MenuItem
          disabled={!canSettleGroup}
          onClick={() => onToggleSettle(groupMembers, allSettled)}
        >
          {allSettled ? <Undo2Icon /> : <CircleCheckIcon />}
          {allSettled ? <T>Reopen group</T> : <T>Settle group</T>}
        </MenuItem>
        {allSnoozed ? (
          <MenuItem disabled={!canSettleGroup} onClick={() => onWake(snoozedThreads)}>
            <AlarmClockOffIcon />
            <T>Wake group</T>
          </MenuItem>
        ) : (
          <MenuSub>
            <MenuSubTrigger
              disabled={
                !canSettleGroup ||
                !groupMembers.some((thread) => canSnooze(thread, { now: preciseNow }))
              }
            >
              <ClockIcon />
              <T>Snooze group</T>
            </MenuSubTrigger>
            <MenuSubPopup>
              {snoozePresets.map((preset) => (
                <MenuItem
                  key={preset.id}
                  onClick={() => {
                    const firstEnv = groupMembers[0]?.environmentId;
                    if (!firstEnv) return;
                    const choice = pickSnoozePreset(
                      snoozePresets,
                      preset.id,
                      timestampFormat,
                      firstEnv,
                      messages,
                    );
                    if (choice) onSnooze(groupMembers, choice);
                  }}
                >
                  {preset.label}
                  <MenuItemDetail>{preset.whenLabel}</MenuItemDetail>
                </MenuItem>
              ))}
              {snoozePresets.length > 0 ? <MenuSeparator /> : null}
              <MenuItem
                onClick={async () => {
                  const choice = await requestCustomSnooze();
                  if (choice) onSnooze(groupMembers, choice);
                }}
              >
                <T>Custom…</T>
              </MenuItem>
            </MenuSubPopup>
          </MenuSub>
        )}
        <MenuSeparator />
        <MenuItem
          disabled={!canEditGroup}
          onClick={() => {
            if (checkThreadOperations(groupMembers, false, messages)) {
              openThreadGroupDialog({ kind: "rename", group, threads: groupMembers });
            }
          }}
        >
          <PencilIcon />
          <T>Edit group</T>
        </MenuItem>
        <MenuItem
          disabled={!canEditGroup}
          onClick={() => {
            if (checkThreadOperations(groupMembers, false, messages)) {
              openThreadGroupDialog({ kind: "dissolve", group, threads: groupMembers });
            }
          }}
        >
          <UngroupIcon />
          <T>Ungroup threads</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function GroupSectionHeader(props: {
  readonly group: ThreadGroup;
  readonly rowId: string;
  readonly collapsed: boolean;
  readonly active: boolean;
  readonly memberCount: number;
  readonly tint: ProjectIconColor | undefined;
  readonly onToggle: () => void;
  readonly onDragStart?: ((event: ReactDragEvent<HTMLLIElement>) => void) | undefined;
  readonly renderMenu: (onOpenChange: (open: boolean) => void) => React.ReactNode;
}) {
  const { group, rowId, collapsed, active, memberCount, tint, onToggle, onDragStart, renderMenu } =
    props;
  const [cutOffName, setCutOffName] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <li
      draggable={onDragStart !== undefined}
      onDragStart={onDragStart}
      className={cn(
        "group/thread-group relative flex h-9 shrink-0 list-none items-center pt-1",
        tint &&
          cn(
            "isolate before:absolute before:inset-x-0 before:top-1 before:bottom-0 before:-z-10 before:rounded-t-md",
            collapsed && "before:rounded-b-md",
            projectIconTintClassName(tint),
          ),
      )}
    >
      <button
        type="button"
        data-sidebar-row={rowId}
        aria-expanded={!collapsed}
        onClick={onToggle}
        className={cn(
          "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md ps-1.5 pe-2.5 any-pointer-coarse:pe-9 text-left text-sm font-medium outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          active
            ? "text-sidebar-foreground"
            : "text-sidebar-foreground/75 hover:text-sidebar-foreground",
        )}
      >
        <ChevronDownIcon
          className={cn("size-3 shrink-0 text-icon-muted", collapsed && "-rotate-90")}
        />
        {group.icon ? <ThreadGroupIcon icon={group.icon} className="size-4 shrink-0" /> : null}
        <SharedTooltipTrigger
          render={
            <span
              ref={(node) => {
                if (node === null) return;
                return observeResize(node, () =>
                  setCutOffName(node.scrollWidth > node.clientWidth ? group.name : null),
                );
              }}
              className="min-w-0 flex-1 truncate"
              dir={textDirection(group.name)}
            />
          }
          label={group.name}
          align="start"
          disabled={cutOffName !== group.name || menuOpen}
        >
          {group.name}
        </SharedTooltipTrigger>
        <span
          className={cn(
            "flex min-w-3 justify-center text-xs font-normal text-secondary-label tabular-nums not-any-pointer-coarse:group-has-[[data-sidebar-action-for]:focus-visible]/thread-group:opacity-0 not-any-pointer-coarse:group-any-hover/thread-group:opacity-0",
            menuOpen && "not-any-pointer-coarse:opacity-0",
          )}
        >
          {memberCount}
        </span>
      </button>
      <span
        className={cn(
          "absolute top-1 right-0.5 bottom-0 flex items-center opacity-0 group-any-hover/thread-group:opacity-100 has-[:focus-visible]:opacity-100 any-pointer-coarse:opacity-100 sm:right-1",
          menuOpen && "opacity-100",
        )}
      >
        {renderMenu(setMenuOpen)}
      </span>
    </li>
  );
}

export function GroupPopoutSidebar(props: {
  readonly popoutKey: string;
  readonly groups: readonly ThreadGroup[];
  readonly members: readonly EnvironmentThreadShell[];
  readonly availableGroups: readonly AvailablePopoutGroup[];
  readonly activeTarget: GroupPopoutTarget | null;
  readonly activeRowThreadKey?: string | null | undefined;
  readonly groupByGroups: boolean;
  readonly onToggleGroupByGroups: () => void;
  readonly onSelectTarget: (target: GroupPopoutTarget) => void;
  readonly onAddGroup: (group: ThreadGroup) => void;
  readonly onRemoveGroup: (groupId: string) => void;
  readonly onSnoozeWindow: (snoozedUntil?: string | null) => void;
  readonly onReturnToMainWindow: () => void;
}) {
  const {
    popoutKey,
    groups,
    members,
    availableGroups,
    activeTarget,
    activeRowThreadKey: activeRowThreadKeyProp,
    groupByGroups,
    onToggleGroupByGroups,
    onSelectTarget,
    onAddGroup,
    onRemoveGroup,
    onSnoozeWindow,
    onReturnToMainWindow,
  } = props;
  const gt = useGT();
  const messages = useMessages();
  const router = useRouter();
  const ownerWindow = useOwnerWindow();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const {
    serverConfigs,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    projectDisplayNameByKey,
    projectIconFallbacksByKey,
  } = useSidebarLookups();
  const delegatedUnderParent = useDelegatedUnderParent();
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const environmentMachineById = useEnvironmentMachines();
  const handleNewThread = useNewThreadHandler();
  const storedRowLayout = useClientSettings((s) => s.sidebarRowLayout);
  const rowLayout = resolveSidebarRowLayout(storedRowLayout);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const threadPopoutWindowsEnabled = useClientSettings((s) => s.threadPopoutWindowsEnabled);
  const groupTintEnabled = useClientSettings((s) => s.sidebarThreadGroupTint);
  const sidebarWorkingShelfEnabled = useClientSettings((s) => s.sidebarWorkingShelfEnabled);
  const showGroupedSections = groupByGroups && groups.length > 1;
  const workingShelfEnabled = !showGroupedSections && sidebarWorkingShelfEnabled;
  const [inboxReturns] = useState(() => createInboxReturnTracker());
  const inboxReturnsVersion = useSyncExternalStore(
    inboxReturns.subscribe,
    inboxReturns.getSnapshot,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the per-window inbox return grace timer when the pop-out unmounts
  useEffect(
    () => () => {
      inboxReturns.observe(null);
    },
    [inboxReturns],
  );
  const acknowledgeWoke = useMarkThreadVisited();
  const setThreadGroups = useSetThreadGroups();
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    confirmAndUnpinThread,
    requestThreadGroupUnpinConfirmation,
    turnThreadIntoProject,
    markThreadUnread,
    archiveThread,
    deleteThread,
  } = useThreadActions();
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });

  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy path`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: {
      target: "branch name",
      unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
      failureMessage: msg("Failed to copy branch name to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy branch`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy thread ID`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });

  const nowMinute = useNowMinute();
  const snoozeWakeClock = useSnoozeWakeClock(members);
  const [workingShelfExpanded, setWorkingShelfExpanded] = useState(false);
  const [snoozedShelfExpanded, setSnoozedShelfExpanded] = useState(false);
  const [settledShelfExpanded, setSettledShelfExpanded] = useState(false);
  const [collapsedGroupIds, setCollapsedGroupIds] = useState<ReadonlySet<string>>(() => new Set());

  const activeThreadKey =
    activeTarget?.kind === "server" ? scopedThreadKey(activeTarget.threadRef) : null;
  const highlightedThreadKey = activeRowThreadKeyProp ?? activeThreadKey;
  const activeDraftId = activeTarget?.kind === "draft" ? activeTarget.draftId : null;
  const draftTerminalLabels = useDraftTerminalLabels();
  const ownedGroupIdSet = new Set(groups.map((entry) => entry.id));
  const { draftIds: listedDraftIds, routeDraftComposer } = useSidebarDrafts(
    null,
    activeDraftId,
    draftTerminalLabels,
    ownedGroupIdSet,
  );
  const draftSessions = useComposerDraftStore((store) => store.draftThreadsByThreadKey);
  const listedDraftIdsByGroup = new Map<string, DraftId[]>();
  for (const draftId of listedDraftIds) {
    const groupId = draftSessions[draftId]?.group?.id;
    if (!groupId) continue;
    const bucket = listedDraftIdsByGroup.get(groupId);
    if (bucket) bucket.push(draftId);
    else listedDraftIdsByGroup.set(groupId, [draftId]);
  }

  const [cutOffName, setCutOffName] = useState<string | null>(null);
  const [renamingThreadKey, setRenamingThreadKey] = useState<string | null>(null);
  const [renamingTitle, setRenamingTitle] = useState("");
  const renamingOriginalTitleRef = useRef("");

  const clockKey = `${nowMinute}:${snoozeWakeClock}:${inboxReturnsVersion}`;
  const inboxObservation = inboxReturns.observe(workingShelfEnabled ? members : null);
  const fullPartition = partitionGroupMembers({
    members,
    delegatedUnderParent,
    serverConfigs,
    clockKey,
    ignoreGroups: !showGroupedSections,
    workingShelfEnabled,
    isWorking: workingShelfEnabled ? inboxObservation.isWorking : undefined,
    inboxReturnAt: workingShelfEnabled ? inboxObservation.returnedAt : undefined,
  });
  const { workingThreads, snoozedThreads, settledThreads, now: preciseNow } = fullPartition;
  const shelves = deriveThreadListShelves({
    workingThreads,
    snoozedThreads,
    settledThreads,
    workingShelfExpanded,
    snoozedShelfExpanded,
    settledShelfExpanded,
    workingRouteThreadKey: highlightedThreadKey,
    parkedRouteThreadKey: highlightedThreadKey,
    settledLimit: settledThreads.length,
    ignoreGroups: !showGroupedSections,
    isListedSettled: () => true,
    unloadedSettledCount: 0,
  });

  const projectLabelForDestination = (projectRef: ScopedProjectRef) => {
    const key = `${projectRef.environmentId}:${projectRef.projectId}` as const;
    const project = projectByKey.get(key);
    return project &&
      project.archivedAt == null &&
      connectedEnvironmentIds.includes(projectRef.environmentId) &&
      readEnvironmentThreadGroupsEnabled(projectRef.environmentId) &&
      readEnvironmentScope(projectRef.environmentId, AuthOrchestrationOperateScope)
      ? (projectDisplayNameByKey.get(key) ?? project.title)
      : null;
  };

  const groupSections = groups.map((group) => {
    const groupMembers = members.filter((member) => member.group?.id === group.id);
    const sectionPartition =
      groups.length === 1
        ? fullPartition
        : partitionGroupMembers({
            members: groupMembers,
            delegatedUnderParent,
            serverConfigs,
            clockKey,
          });
    const destinations: readonly ThreadGroupDestination[] = threadGroupDestinations({
      members: groupMembers,
      projectLabel: projectLabelForDestination,
      environmentLabel: (environmentId) => environmentLabelById.get(environmentId) ?? null,
    });
    return {
      group,
      groupMembers,
      pinnedThreads: sectionPartition.pinnedThreads,
      activeThreads: sectionPartition.activeThreads,
      snoozedThreads: sectionPartition.snoozedThreads,
      settledThreads: sectionPartition.settledThreads,
      destinations,
    };
  });

  const orderedActiveMembers = showGroupedSections
    ? groupSections.flatMap((section) => [...section.pinnedThreads, ...section.activeThreads])
    : [
        ...fullPartition.pinnedThreads,
        ...fullPartition.activeThreads,
        ...shelves.visibleWorkingThreads,
      ];

  const selectThread = useStableCallback((threadRef: ScopedThreadRef) => {
    if (isMobile) setOpenMobile(false);
    onSelectTarget({ kind: "server", threadRef });
  });
  const selectDraft = useStableCallback((draftId: DraftId) => {
    const session = useComposerDraftStore.getState().getDraftSession(draftId);
    if (!session) return;
    if (isMobile) setOpenMobile(false);
    onSelectTarget({
      kind: "draft",
      draftId,
      threadRef: session.promotedTo ?? scopeThreadRef(session.environmentId, session.threadId),
    });
  });

  const handleThreadFileDrop = useStableCallback((threadRef: ScopedThreadRef, files: File[]) => {
    useSidebarPendingFileDropStore.getState().queuePendingFileDrop({
      target: threadRef,
      files,
    });
    selectThread(threadRef);
  });

  const handleDraftFileDrop = useStableCallback((draftId: DraftId, files: File[]) => {
    const session = useComposerDraftStore.getState().getDraftSession(draftId);
    if (!session) return;
    useSidebarPendingFileDropStore.getState().queuePendingFileDrop({
      target: session.promotedTo ?? draftId,
      files,
    });
    selectDraft(draftId);
  });

  const pickNextAfterPark = (parkedKey: string): ScopedThreadRef | null => {
    const index = orderedActiveMembers.findIndex((thread) => threadShellKey(thread) === parkedKey);
    const next =
      index >= 0
        ? (orderedActiveMembers[index + 1] ?? orderedActiveMembers[index - 1])
        : orderedActiveMembers.find((thread) => threadShellKey(thread) !== parkedKey);
    return next ? scopeThreadRef(next.environmentId, next.id) : null;
  };

  const advanceIfStillActive = (
    parkedRef: ScopedThreadRef,
    action: "settle" | "snooze",
    nextRef: ScopedThreadRef | null,
  ) => {
    if (nextRef === null) return;
    const parkedKey = scopedThreadKey(parkedRef);
    const currentPopout = findGroupPopoutByKey(popoutKey);
    const currentKey =
      currentPopout?.window === ownerWindow && currentPopout.activeTarget?.kind === "server"
        ? scopedThreadKey(currentPopout.activeTarget.threadRef)
        : null;
    const now = new Date().toISOString();
    if (
      !currentPopout ||
      !shouldNavigateAfterThreadPark({
        threadKey: parkedKey,
        currentThreadKey: currentKey,
        action,
        now,
        thread: readThreadShell(parkedRef),
      })
    ) {
      return;
    }
    const candidate = readThreadShell(nextRef);
    if (
      !candidate ||
      candidate.archivedAt !== null ||
      candidate.deletedAt != null ||
      !currentPopout.groups.some((entry) => entry.id === candidate.group?.id) ||
      candidate.settledOverride === "settled" ||
      effectiveSnoozed(candidate, { now })
    ) {
      return;
    }
    onSelectTarget({ kind: "server", threadRef: nextRef });
  };

  const attemptSettle = useStableCallback((threadRef: ScopedThreadRef) => {
    const threadKey = scopedThreadKey(threadRef);
    const nextRef = threadKey === activeThreadKey ? pickNextAfterPark(threadKey) : null;
    void settleThread(threadRef).then((result) => {
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to settle thread`,
              description:
                thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
                gt`An error occurred.`,
            }),
          );
        }
        return;
      }
      advanceIfStillActive(threadRef, "settle", nextRef);
    });
  });

  const attemptUnsettle = useStableCallback((threadRef: ScopedThreadRef) => {
    void unsettleThread(threadRef).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to un-settle thread`,
            description:
              thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
              gt`An error occurred.`,
          }),
        );
      }
    });
  });

  const attemptSnooze = useStableCallback(
    (threadRef: ScopedThreadRef, preset: Pick<SnoozePreset, "snoozedUntil">) => {
      const threadKey = scopedThreadKey(threadRef);
      const nextRef = threadKey === activeThreadKey ? pickNextAfterPark(threadKey) : null;
      void snoozeThread(threadRef, preset.snoozedUntil).then((result) => {
        if (result._tag === "Failure") {
          if (!isAtomCommandInterrupted(result)) {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: gt`Failed to snooze thread`,
                description:
                  thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
                  gt`An error occurred.`,
              }),
            );
          }
          return;
        }
        advanceIfStillActive(threadRef, "snooze", nextRef);
      });
    },
  );

  const attemptUnsnooze = useStableCallback((threadRef: ScopedThreadRef) => {
    void unsnoozeThread(threadRef).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to wake thread`,
            description:
              thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
              gt`An error occurred.`,
          }),
        );
      }
    });
  });

  const attemptPin = useStableCallback((threadRef: ScopedThreadRef) => {
    void pinThread(threadRef).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to pin thread`,
            description:
              thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
              gt`An error occurred.`,
          }),
        );
      }
    });
  });

  const attemptUnpin = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      confirmation?: ReturnType<typeof requestThreadGroupUnpinConfirmation>,
    ) => {
      void confirmAndUnpinThread(threadRef, confirmation).then((result) => {
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to unpin thread`,
              description:
                thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
                gt`An error occurred.`,
            }),
          );
        }
      });
    },
  );

  // Send-and-next stops at the end of the window's list (new draft in the thread's group) instead of wrapping.
  const planNextThread = useStableCallback((threadRef: ScopedThreadRef) => {
    const threadKey = scopedThreadKey(threadRef);
    if (threadKey !== activeThreadKey) return () => {};
    const currentIndex = orderedActiveMembers.findIndex(
      (thread) => threadShellKey(thread) === threadKey,
    );
    const nextRefs =
      currentIndex === -1
        ? []
        : orderedActiveMembers
            .slice(currentIndex + 1)
            .map((thread) => scopeThreadRef(thread.environmentId, thread.id));
    const currentThread =
      orderedActiveMembers[currentIndex] ??
      members.find((thread) => threadShellKey(thread) === threadKey);
    const targetSection =
      groupSections.find((section) => section.group.id === currentThread?.group?.id) ??
      groupSections[0];
    const fallbackProjectRef =
      targetSection?.destinations.find(
        (destination) =>
          currentThread !== undefined &&
          destination.projectRef.environmentId === currentThread.environmentId &&
          destination.projectRef.projectId === currentThread.projectId,
      )?.projectRef ??
      targetSection?.destinations[0]?.projectRef ??
      null;
    const targetGroup = targetSection?.group ?? null;
    return () => {
      const currentPopout = findGroupPopoutByKey(popoutKey);
      if (
        !currentPopout ||
        currentPopout.window !== ownerWindow ||
        currentPopout.activeTarget?.kind !== "server" ||
        scopedThreadKey(currentPopout.activeTarget.threadRef) !== threadKey
      ) {
        return;
      }
      const now = new Date().toISOString();
      const nextRef = nextRefs.find((ref) => {
        const candidate = readThreadShell(ref);
        return (
          candidate !== null &&
          candidate.archivedAt === null &&
          candidate.deletedAt == null &&
          currentPopout.groups.some((entry) => entry.id === candidate.group?.id) &&
          candidate.settledOverride !== "settled" &&
          !effectiveSnoozed(candidate, { now })
        );
      });
      if (nextRef) {
        onSelectTarget({ kind: "server", threadRef: nextRef });
      } else if (fallbackProjectRef && targetGroup) {
        void handleNewThread(fallbackProjectRef, { group: targetGroup });
      }
    };
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this pop-out window's settle/snooze/send-and-next handlers so thread shortcuts and header actions advance inside the window
  useEffect(() => {
    const unregisterSettle = registerSettleAndAdvance(attemptSettle, ownerWindow);
    const unregisterSnooze = registerSnoozeAndAdvance(attemptSnooze, ownerWindow);
    const unregisterAdvance = registerAdvanceToNextThread(planNextThread, ownerWindow);
    return () => {
      unregisterSettle();
      unregisterSnooze();
      unregisterAdvance();
    };
  }, [attemptSettle, attemptSnooze, ownerWindow, planNextThread]);

  const orderedRowKeys: string[] = [];
  const draftIdByRowKey = new Map<string, DraftId>();
  const threadRefByRowKey = new Map<string, ScopedThreadRef>();
  const pushDraftIds = (draftIds: readonly DraftId[]) => {
    for (const draftId of draftIds) {
      const rowKey = `draft:${draftId}`;
      orderedRowKeys.push(rowKey);
      draftIdByRowKey.set(rowKey, draftId);
    }
  };
  const pushDrafts = (groupId: string) => {
    pushDraftIds(listedDraftIdsByGroup.get(groupId) ?? EMPTY_DRAFT_IDS);
  };
  const pushThreads = (threads: readonly EnvironmentThreadShell[]) => {
    for (const thread of threads) {
      const ref = scopeThreadRef(thread.environmentId, thread.id);
      const rowKey = scopedThreadKey(ref);
      orderedRowKeys.push(rowKey);
      threadRefByRowKey.set(rowKey, ref);
    }
  };
  const mainThreads: EnvironmentThreadShell[] = [];
  if (!showGroupedSections) {
    pushDraftIds(listedDraftIds);
    mainThreads.push(...fullPartition.pinnedThreads, ...fullPartition.activeThreads);
    pushThreads(mainThreads);
    pushThreads(shelves.visibleWorkingThreads);
  } else {
    for (const section of groupSections) {
      const collapsed = collapsedGroupIds.has(section.group.id);
      if (!collapsed) pushDrafts(section.group.id);
      const visibleRows = [...section.pinnedThreads, ...section.activeThreads];
      const shownRows = collapsed
        ? visibleRows.filter((thread) => threadShellKey(thread) === highlightedThreadKey)
        : visibleRows;
      mainThreads.push(...shownRows);
      pushThreads(shownRows);
    }
  }
  pushThreads(shelves.visibleSnoozedThreads);
  pushThreads(shelves.renderedSettledThreads);

  const lastJumpThread = lastSidebarJumpThread({
    mainThreads,
    workingThreads: shelves.visibleWorkingThreads,
    workingShelfExpanded: !showGroupedSections && workingShelfExpanded,
  });
  const lastJumpThreadKey = lastJumpThread === null ? null : threadShellKey(lastJumpThread);

  const activeRowKey =
    activeDraftId !== null ? `draft:${activeDraftId}` : (highlightedThreadKey ?? null);
  const [routeReveal] = useState<SidebarRouteReveal>(() => ({
    observedKey: null,
    pendingKey: null,
  }));
  const revealActiveRow = useActiveRowReveal(routeReveal, activeRowKey);

  const jumpLabelByKey = new Map<string, string>();
  for (const [index, rowKey] of orderedRowKeys.entries()) {
    const jumpCommand = threadJumpCommandForIndex(index);
    if (!jumpCommand) break;
    const label = shortcutLabelForCommand(keybindings, jumpCommand);
    if (label) jumpLabelByKey.set(rowKey, label);
  }
  const showJumpHints = useThreadJumpHintsVisible(keybindings, activeTarget?.threadRef ?? null, {
    view: ownerWindow,
    popout: true,
  });
  const draftJumpLabelById = showJumpHints
    ? new Map(
        listedDraftIds.flatMap((id) => {
          const label = jumpLabelByKey.get(`draft:${id}`);
          return label ? [[id, label] as const] : [];
        }),
      )
    : null;

  const revealShelfForTarget = useStableCallback((target: GroupPopoutTarget) => {
    if (target.kind !== "server") return;
    const ancestorRef = resolveListedAncestorThreadRef(target.threadRef, readThreadShells());
    const targetKey = scopedThreadKey(ancestorRef);
    if (
      !showGroupedSections &&
      fullPartition.workingThreads.some((t) => threadShellKey(t) === targetKey)
    ) {
      setWorkingShelfExpanded(true);
    } else if (fullPartition.snoozedThreads.some((t) => threadShellKey(t) === targetKey)) {
      setSnoozedShelfExpanded(true);
    } else if (fullPartition.settledThreads.some((t) => threadShellKey(t) === targetKey)) {
      setSettledShelfExpanded(true);
    }
  });

  const resolveValidPopoutTarget = useStableCallback(
    (target: GroupPopoutTarget): GroupPopoutTarget | null => {
      const hiddenKeys = appAtomRegistry.get(environmentThreadShells.hiddenThreadKeysAtom);
      if (target.kind === "server") {
        const shell = readThreadShell(target.threadRef);
        if (
          hiddenKeys.has(threadKey(target.threadRef)) ||
          shell?.archivedAt != null ||
          shell?.deletedAt != null
        ) {
          return null;
        }
        const ownerGroup = readThreadOwnerGroup(target.threadRef);
        if (ownerGroup === null || !ownedGroupIdSet.has(ownerGroup.id)) {
          return null;
        }
        return target;
      }
      const draftStore = useComposerDraftStore.getState();
      const session = draftStore.getDraftSession(target.draftId);
      if (session !== null) {
        const ref = session.promotedTo ?? scopeThreadRef(session.environmentId, session.threadId);
        if (hiddenKeys.has(threadKey(ref)) || !ownedGroupIdSet.has(session.group?.id ?? "")) {
          return null;
        }
        return { kind: "draft", draftId: target.draftId, threadRef: ref };
      }
      const promotedRef = draftStore.getPromotedDraftRedirect(target.draftId) ?? target.threadRef;
      const promotedShell = readThreadShell(promotedRef);
      if (
        promotedShell === null ||
        promotedShell.archivedAt !== null ||
        promotedShell.deletedAt != null ||
        hiddenKeys.has(threadKey(promotedRef)) ||
        !ownedGroupIdSet.has(promotedShell.group?.id ?? "")
      ) {
        return null;
      }
      return { kind: "server", threadRef: promotedRef };
    },
  );

  const navigateHistory = useStableCallback((direction: -1 | 1) => {
    const landed = navigateGroupPopoutHistory(popoutKey, direction, resolveValidPopoutTarget);
    if (landed !== null) revealShelfForTarget(landed);
  });

  const cycleRecentTarget = useStableCallback((direction: 1 | -1) => {
    const landed = cycleGroupPopoutRecentTarget(popoutKey, direction, resolveValidPopoutTarget);
    if (landed !== null) revealShelfForTarget(landed);
  });

  const handleNavigationShortcut = useStableCallback((event: KeyboardEvent, capture: boolean) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      isCommandPaletteOpen(ownerWindow) ||
      isModelPickerOpen(ownerWindow.document)
    ) {
      return;
    }
    if (isInsideKeybindingCapture(event.target)) return;
    const activeThreadRef = activeTarget?.threadRef ?? null;
    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      matchCommand: (candidate) =>
        capture
          ? threadTraversalDirectionFromCommand(candidate) !== null
          : candidate === "thread.jump.last" || threadJumpIndexFromCommand(candidate) !== null,
      readContext: () =>
        threadShortcutContext(activeThreadRef, { doc: ownerWindow.document, popout: true }),
    });
    const traversalDirection = capture ? threadTraversalDirectionFromCommand(command) : null;
    const jumpLast = !capture && command === "thread.jump.last";
    const jumpIndex = capture ? null : threadJumpIndexFromCommand(command ?? "");
    if (traversalDirection === null && jumpIndex === null && !jumpLast) return;
    if (blockConfirmationShortcut(event)) return;

    const targetRowKey =
      traversalDirection !== null
        ? resolveAdjacentThreadId({
            threadIds: orderedRowKeys,
            currentThreadId: activeRowKey,
            direction: traversalDirection,
          })
        : jumpLast
          ? lastJumpThreadKey
          : (orderedRowKeys[jumpIndex!] ?? null);
    if (!targetRowKey) return;
    const targetDraftId = draftIdByRowKey.get(targetRowKey);
    const targetThreadRef = threadRefByRowKey.get(targetRowKey);
    if (targetDraftId === undefined && targetThreadRef === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (targetDraftId !== undefined) selectDraft(targetDraftId);
    else if (targetThreadRef !== undefined) selectThread(targetThreadRef);
  });

  const handleToggleGroupsShortcut = useStableCallback((event: KeyboardEvent) => {
    if (event.repeat || groups.length <= 1) return false;
    event.preventDefault();
    event.stopPropagation();
    onToggleGroupByGroups();
  });
  const readToggleGroupsContext = useStableCallback(() => ({
    ...threadShortcutContext(activeTarget?.threadRef ?? null, {
      doc: ownerWindow.document,
      popout: true,
    }),
    usagePageOpen: false,
  }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this pop-out window's group toggle, navigation history, and recent-thread shortcuts
  useEffect(() => {
    const disposers = [
      registerCommands(
        { "sidebar.toggleGroups": handleToggleGroupsShortcut },
        {
          view: ownerWindow,
          when: () =>
            !isCommandPaletteOpen(ownerWindow) && !isModelPickerOpen(ownerWindow.document),
          context: readToggleGroupsContext,
        },
      ),
      registerCommands(
        {
          "navigation.back": (event) => {
            event.preventDefault();
            event.stopPropagation();
            navigateHistory(-1);
          },
          "navigation.forward": (event) => {
            event.preventDefault();
            event.stopPropagation();
            navigateHistory(1);
          },
          "thread.recent.next": (event) => {
            if (isCommandPaletteOpen(ownerWindow)) return false;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) cycleRecentTarget(1);
          },
          "thread.recent.previous": (event) => {
            if (isCommandPaletteOpen(ownerWindow)) return false;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) cycleRecentTarget(-1);
          },
        },
        {
          view: ownerWindow,
          capture: true,
          when: (event) => !isInsideKeybindingCapture(event.target),
          context: readToggleGroupsContext,
        },
      ),
    ];
    const onMouseUp = (event: MouseEvent) => {
      if (event.button === 3) {
        event.preventDefault();
        navigateHistory(-1);
      } else if (event.button === 4) {
        event.preventDefault();
        navigateHistory(1);
      }
    };
    ownerWindow.addEventListener("mouseup", onMouseUp, true);
    const unsubscribeMenu = window.desktopBridge?.onMenuAction((action) => {
      if (useThreadPopoutStore.getState().workingKey !== popoutKey) return;
      if (action === "navigation.back") navigateHistory(-1);
      else if (action === "navigation.forward") navigateHistory(1);
    });
    return () => {
      for (const dispose of disposers) dispose();
      ownerWindow.removeEventListener("mouseup", onMouseUp, true);
      unsubscribeMenu?.();
    };
  }, [
    cycleRecentTarget,
    handleToggleGroupsShortcut,
    navigateHistory,
    ownerWindow,
    popoutKey,
    readToggleGroupsContext,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to this pop-out window's keydown for previous/next thread traversal and numbered jumps
  useEffect(() => {
    const onCaptureKeyDown = (event: KeyboardEvent) => handleNavigationShortcut(event, true);
    const onBubbleKeyDown = (event: KeyboardEvent) => handleNavigationShortcut(event, false);
    ownerWindow.addEventListener("keydown", onCaptureKeyDown, true);
    ownerWindow.addEventListener("keydown", onBubbleKeyDown);
    return () => {
      ownerWindow.removeEventListener("keydown", onCaptureKeyDown, true);
      ownerWindow.removeEventListener("keydown", onBubbleKeyDown);
    };
  }, [handleNavigationShortcut, ownerWindow]);

  const startThreadRename = useStableCallback((threadRef: ScopedThreadRef, title: string) => {
    setRenamingThreadKey(scopedThreadKey(threadRef));
    setRenamingTitle(title);
    renamingOriginalTitleRef.current = title;
  });
  const cancelThreadRename = useStableCallback(() => {
    setRenamingThreadKey(null);
    setRenamingTitle("");
  });
  const commitThreadRename = useStableCallback((threadRef: ScopedThreadRef, title: string) => {
    const originalTitle = renamingOriginalTitleRef.current;
    const trimmed = title.trim();
    setRenamingThreadKey(null);
    setRenamingTitle("");
    if (!trimmed || trimmed === originalTitle) return;
    void updateThreadMetadata({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, title: trimmed },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to rename thread`,
            description:
              thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
              gt`An error occurred.`,
          }),
        );
      }
    });
  });

  const handleThreadClick = useStableCallback(
    (event: ReactMouseEvent, threadRef: ScopedThreadRef) => {
      if (isSidebarNestedLinkClick(event.target)) return;
      selectThread(threadRef);
    },
  );

  const handleThreadContextMenu = useStableCallback(
    (threadRef: ScopedThreadRef, position: { x: number; y: number }, source: ContextMenuSource) => {
      const api = readLocalApi();
      const thread = readThreadShell(threadRef);
      if (!api || !thread) return;
      void (async () => {
        const now = new Date();
        const configLoaded = serverConfigs.has(thread.environmentId);
        const presets = resolveSnoozePresets(now, timestampFormat, thread.environmentId, messages);
        const wasSinglePoppedOut = isSingleThreadPoppedOut(threadRef);
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildSidebarThreadMenuItems(
              {
                canOperate: readEnvironmentScope(
                  threadRef.environmentId,
                  AuthOrchestrationOperateScope,
                ),
                canTriage: threadTriagePermitted(threadRef.environmentId),
                ...(readEnvironmentThreadGroupsEnabled(thread.environmentId)
                  ? { grouped: !!thread.group }
                  : {}),
                branch: thread.branch ?? null,
                isPinned: thread.pinnedAt != null,
                isSettled: configLoaded && thread.settledOverride === "settled",
                isSnoozed: configLoaded && effectiveSnoozed(thread, { now: now.toISOString() }),
                canSnoozeNow: canSnooze(thread, { now: now.toISOString() }),
                isRegeneratingTitle: thread.titleRegeneration != null,
                isRunning: !threadRuntimeCanArchive(thread.runtime),
                hasCompletedRun: canMarkLatestRunUnread(thread.latestRun),
                canShareWithGuest: appAtomRegistry.get(
                  canShareWithGuestAtom(threadRef.environmentId),
                ),
                canMoveWorkspace: canMoveThreadWorkspace(thread),
                canContinueElsewhere:
                  threadCanStartHandoff(thread.handoff) &&
                  readCanMoveThreads(threadRef.environmentId),
                canTurnIntoProject: canTurnThreadIntoProject(threadRef),
                canRename: true,
                canPopout:
                  threadPopoutsSupported && (threadPopoutWindowsEnabled || wasSinglePoppedOut),
                isPoppedOut: wasSinglePoppedOut,
                supports: {
                  settlement: configLoaded,
                  snooze: configLoaded,
                  pinning: configLoaded,
                  titleRegeneration: configLoaded,
                },
                snoozePresets: presets,
                confirmsDelete: confirmThreadDelete,
              },
              messages,
            ),
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        if (
          threadActionRequiresOperate(clicked.value) &&
          !checkThreadOperations([thread], isThreadTriageAction(clicked.value), messages)
        ) {
          return;
        }
        if (clicked.value.startsWith("snooze:")) {
          const preset =
            clicked.value === "snooze:custom"
              ? await requestCustomSnooze()
              : pickSnoozePreset(
                  presets,
                  clicked.value.slice("snooze:".length),
                  timestampFormat,
                  thread.environmentId,
                  messages,
                );
          if (preset) attemptSnooze(threadRef, preset);
          return;
        }
        switch (clicked.value) {
          case "group":
            openThreadGroupDialog({ kind: "add", threads: [thread] });
            return;
          case "ungroup":
            void setThreadGroups(ungrouped([thread]));
            return;
          case "popout":
            if (wasSinglePoppedOut) returnThreadToMainWindow(router, threadRef);
            else popOutThread(threadRef, messages);
            return;
          case "settle":
            attemptSettle(threadRef);
            return;
          case "unsettle":
            attemptUnsettle(threadRef);
            return;
          case "unsnooze":
            attemptUnsnooze(threadRef);
            return;
          case "pin":
            attemptPin(threadRef);
            return;
          case "unpin":
            attemptUnpin(threadRef);
            return;
          case "rename":
            startThreadRename(threadRef, thread.title);
            return;
          case "regenerate-title": {
            if (thread.titleRegeneration != null) return;
            const toast = titleRegenerationToast(
              [
                await regenerateThreadTitle({
                  environmentId: threadRef.environmentId,
                  input: { threadId: threadRef.threadId },
                }),
              ],
              messages,
            );
            if (toast) toastManager.add(toast);
            return;
          }
          case "mark-unread":
            markThreadUnread(threadRef);
            return;
          case "move-workspace":
            openThreadWorkspaceDialog(threadRef, "project");
            return;
          case "continue-elsewhere":
            openThreadHandoffDialog(threadRef);
            return;
          case "share-guest":
            openGuestShareDialog(threadRef);
            return;
          case "turn-into-project": {
            const result = await turnThreadIntoProject(threadRef);
            if (result._tag === "Success") {
              toastManager.add({
                type: "success",
                title: gt`Project created`,
                description: thread.title,
              });
            } else if (!isAtomCommandInterrupted(result)) {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Could not turn thread into a project`,
                  description:
                    thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
                    gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "copy-path": {
            const project = projectByKey.get(`${thread.environmentId}:${thread.projectId}`);
            const workspacePath = thread.worktreePath ?? project?.workspaceRoot ?? null;
            if (!workspacePath) {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Path unavailable`,
                  description: gt`This thread does not have a workspace path to copy.`,
                }),
              );
              return;
            }
            copyPathToClipboard(workspacePath, { path: workspacePath });
            return;
          }
          case "copy-branch":
            if (thread.branch) copyBranchToClipboard(thread.branch, { branch: thread.branch });
            return;
          case "copy-thread":
            void copyThreadReference(
              threadChipCopyTarget(threadRef, thread.title, configuredHostedAppUrl(), messages),
            );
            return;
          case "copy-thread-id":
            copyThreadIdToClipboard(thread.id, { threadId: thread.id });
            return;
          case "archive": {
            if (confirmThreadArchive) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(messages(msg`Archive thread "${{ title: thread.title }}"?`)),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            const result = await archiveThread(threadRef);
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to archive thread`,
                  description:
                    thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
                    gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "delete": {
            if (confirmThreadDelete) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(
                  [
                    messages(msg`Delete thread "${{ title: thread.title }}"?`),
                    messages(msg("This permanently clears conversation history for this thread.")),
                  ].join("\n"),
                  { variant: "destructive" },
                ),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            const result = await deleteThread(threadRef);
            if (
              result._tag === "Failure" &&
              !isAtomCommandInterrupted(result) &&
              readThreadShell(threadRef) !== null
            ) {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to delete thread`,
                  description:
                    thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
                    gt`An error occurred.`,
                }),
              );
            }
            return;
          }
        }
      })();
    },
  );

  const handleDraftContextMenu = useStableCallback(
    (draftId: DraftId, position: { x: number; y: number }, source: ContextMenuSource) => {
      const api = readLocalApi();
      const session = useComposerDraftStore.getState().getDraftSession(draftId);
      if (!api || !session || session.promotedTo) return;
      const project = projectByKey.get(`${session.environmentId}:${session.projectId}`) ?? null;
      const path = session.worktreePath ?? project?.workspaceRoot ?? null;
      const branch = session.branch ?? null;
      void (async () => {
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildDraftActionMenuItems(
              { hasPath: path !== null, hasBranch: branch !== null, hasProject: false },
              messages,
            ),
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        if (clicked.value === "copy-path" && path) copyPathToClipboard(path, { path });
        else if (clicked.value === "copy-branch" && branch)
          copyBranchToClipboard(branch, { branch });
        else if (clicked.value === "discard") {
          // The menu may outlive draft promotion; discarding then would strand the send.
          const current = useComposerDraftStore.getState().getDraftSession(draftId);
          if (current && !current.promotedTo) discardComposerDraft(draftId);
        }
      })();
    },
  );

  const startThreadInGroup = (group: ThreadGroup, projectRef: ScopedProjectRef) => {
    if (isMobile) setOpenMobile(false);
    void handleNewThread(projectRef, { group });
  };

  const toggleGroupPin = (
    group: ThreadGroup,
    pinnedMembers: readonly EnvironmentThreadShell[],
    pinTargets: readonly EnvironmentThreadShell[],
  ) => {
    if (pinnedMembers.length > 0) {
      const confirmation = requestThreadGroupUnpinConfirmation(group.name);
      for (const member of pinnedMembers) {
        attemptUnpin(scopeThreadRef(member.environmentId, member.id), confirmation);
      }
      return;
    }
    // Each pin goes to the top of Pinned, so pin the last thread first.
    for (const member of pinTargets.toReversed()) {
      if (member.pinnedAt == null) {
        attemptPin(scopeThreadRef(member.environmentId, member.id));
      }
    }
  };

  const toggleGroupSettle = (
    groupMembers: readonly EnvironmentThreadShell[],
    allSettled: boolean,
  ) => {
    if (!checkThreadOperations(groupMembers, true, messages)) return;
    if (allSettled) {
      void Promise.all(
        groupMembers.map((member) =>
          unsettleThread(scopeThreadRef(member.environmentId, member.id)),
        ),
      ).then((results) => reportBulkFailure(results, gt`Failed to un-settle thread`, messages));
      return;
    }
    const unsettled = groupMembers.filter((member) => member.settledOverride !== "settled");
    void Promise.all(
      unsettled.map((member) => settleThread(scopeThreadRef(member.environmentId, member.id))),
    ).then((results) => reportBulkFailure(results, gt`Failed to settle thread`, messages));
  };

  const snoozeGroup = (
    groupMembers: readonly EnvironmentThreadShell[],
    choice: Pick<SnoozePreset, "snoozedUntil">,
  ) => {
    if (!checkThreadOperations(groupMembers, true, messages)) return;
    const targets = groupMembers.filter((member) => canSnooze(member, { now: preciseNow }));
    void Promise.all(
      targets.map((member) =>
        snoozeThread(scopeThreadRef(member.environmentId, member.id), choice.snoozedUntil),
      ),
    ).then((results) => reportBulkFailure(results, gt`Failed to snooze thread`, messages));
  };

  const wakeGroup = (snoozedMembers: readonly EnvironmentThreadShell[]) => {
    if (!checkThreadOperations(snoozedMembers, true, messages)) return;
    void Promise.all(
      snoozedMembers.map((member) =>
        unsnoozeThread(scopeThreadRef(member.environmentId, member.id)),
      ),
    ).then((results) => reportBulkFailure(results, gt`Failed to wake thread`, messages));
  };

  const toggleGroupCollapsed = (groupId: string) => {
    setCollapsedGroupIds((previous) => {
      const next = new Set(previous);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  };

  const handleThreadContextDragStart = useStableCallback(
    (threadRef: ScopedThreadRef, title: string, event: ReactDragEvent<HTMLLIElement>) => {
      event.dataTransfer.setData(
        COMPOSER_THREAD_CONTEXT_DRAG_TYPE,
        encodeThreadContextDragPayload([
          {
            environmentId: threadRef.environmentId,
            threadId: threadRef.threadId,
            title: title.trim() || gt`Thread`,
          },
        ]),
      );
      event.dataTransfer.effectAllowed = "copyMove";
    },
  );

  const renderThreadRow = (
    thread: EnvironmentThreadShell,
    section: SidebarSection,
    options?: {
      readonly navigationParent?: string | undefined;
      readonly lastInGroup?: boolean | undefined;
      readonly activeGroup?: boolean | undefined;
      readonly groupTint?: ProjectIconColor | undefined;
    },
  ) => {
    const threadKey = threadShellKey(thread);
    const isCard = section === "active" || section === "pinned" || section === "working";
    return (
      <SidebarThreadRow
        key={threadKey}
        thread={thread}
        variant={isCard ? "card" : "slim"}
        layout={rowLayout}
        section={section}
        lastInGroup={options?.lastInGroup}
        activeGroup={options?.activeGroup}
        groupTint={options?.groupTint}
        navigationParent={
          options?.navigationParent ??
          (section === "working" || section === "snoozed" || section === "settled"
            ? `shelf:${section}`
            : undefined)
        }
        variantAction={
          section === "snoozed" ? "unsnooze" : section === "settled" ? "unsettle" : "settle"
        }
        settlementSupported={serverConfigs.has(thread.environmentId)}
        snoozeSupported={serverConfigs.has(thread.environmentId)}
        pinningSupported={serverConfigs.has(thread.environmentId)}
        multiplePullRequestsSupported={serverConfigs.has(thread.environmentId)}
        isPinned={thread.pinnedAt != null}
        dropVerb={null}
        dragOverPinned={false}
        sweepAction={null}
        snoozedUntil={section === "snoozed" ? (thread.snoozedUntil ?? null) : null}
        wokeAt={threadWokeAt(thread, { now: preciseNow })}
        isActive={highlightedThreadKey === threadKey}
        revealRef={highlightedThreadKey === threadKey ? revealActiveRow : undefined}
        isRouteThread={activeThreadKey === threadKey}
        readOpensPullRequestsInRightPanel={NEVER_OPEN_PR_IN_RIGHT_PANEL}
        jumpLabel={showJumpHints ? (jumpLabelByKey.get(threadKey) ?? null) : null}
        environmentLabel={environmentLabelById.get(thread.environmentId) ?? null}
        environmentMachine={environmentMachineById.get(thread.environmentId) ?? "server"}
        project={projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null}
        projectIconFallbacks={projectIconFallbacksByKey.get(
          `${thread.environmentId}:${thread.projectId}`,
        )}
        projectDisplayName={
          projectDisplayNameByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
        }
        providerEntryByInstanceId={
          providerEntriesByEnvironment.get(thread.environmentId) ?? EMPTY_PROVIDER_ENTRIES
        }
        timestampFormat={timestampFormat}
        onThreadClick={handleThreadClick}
        onThreadActivate={selectThread}
        onStartRename={startThreadRename}
        onRenameTitleChange={setRenamingTitle}
        onCommitRename={commitThreadRename}
        onCancelRename={cancelThreadRename}
        isRenaming={renamingThreadKey === threadKey}
        renamingTitle={renamingThreadKey === threadKey ? renamingTitle : ""}
        onContextMenu={handleThreadContextMenu}
        onSettle={attemptSettle}
        onActionSweepStart={NOOP_ACTION_SWEEP}
        onUnsettle={attemptUnsettle}
        onSnooze={attemptSnooze}
        onUnsnooze={attemptUnsnooze}
        onUnpin={attemptUnpin}
        onAcknowledgeWoke={acknowledgeWoke}
        onFileDropThreads={handleThreadFileDrop}
        onThreadContextDragStart={handleThreadContextDragStart}
      />
    );
  };

  const [multiWindowSnoozePresets, setMultiWindowSnoozePresets] = useState<readonly SnoozePreset[]>(
    [],
  );
  const refreshMultiWindowSnoozePresets = () => {
    setMultiWindowSnoozePresets(
      resolveSnoozePresets(
        new Date(),
        timestampFormat,
        members[0]?.environmentId ?? null,
        messages,
      ),
    );
  };
  const singleSection = groupSections.length === 1 ? groupSections[0]! : null;
  const toggleGroupsShortcutLabel = shortcutLabelForCommand(keybindings, "sidebar.toggleGroups");
  const groupsCountLabel = gt`${plural(
    { count: groups.length },
    {
      one: part`${{ count: groups.length }} group`,
      other: part`${{ count: groups.length }} groups`,
    },
  )}`;
  const listLabel = singleSection !== null ? singleSection.group.name : groupsCountLabel;

  return (
    <>
      <div
        className={cn(
          "relative flex h-[var(--workspace-topbar-height)] shrink-0 flex-row items-center gap-1 pr-2",
          isElectron && "drag-region",
        )}
      >
        <div className="relative top-[calc(var(--workspace-controls-top)-env(safe-area-inset-top))] z-10 ml-[calc(var(--workspace-controls-left)-env(safe-area-inset-left))] flex shrink-0 items-center md:hidden">
          <SidebarTrigger
            variant="ghost"
            className="relative top-auto translate-y-0"
            aria-label={gt`Toggle group sidebar`}
          />
        </div>
        {singleSection ? (
          <>
            <div className="ml-[var(--workspace-titlebar-content-left)] flex min-w-0 flex-1 items-center gap-1.5 max-md:ml-1">
              {singleSection.group.icon ? (
                <ThreadGroupIcon icon={singleSection.group.icon} className="size-4 shrink-0" />
              ) : null}
              <SharedTooltipTrigger
                render={
                  <span
                    ref={(node) => {
                      if (node === null) return;
                      return observeResize(node, () =>
                        setCutOffName(
                          node.scrollWidth > node.clientWidth ? singleSection.group.name : null,
                        ),
                      );
                    }}
                    className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground"
                    dir={textDirection(singleSection.group.name)}
                  />
                }
                label={singleSection.group.name}
                align="start"
                disabled={cutOffName !== singleSection.group.name}
              >
                {singleSection.group.name}
              </SharedTooltipTrigger>
              <span className="shrink-0 text-xs text-secondary-label tabular-nums">
                {members.length}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]">
              <AddGroupMenuButton availableGroups={availableGroups} onAddGroup={onAddGroup} />
              {singleSection.destinations.length > 1 ? (
                <Menu>
                  <SharedTooltipTrigger
                    render={
                      <MenuTrigger
                        render={
                          <Button
                            size="icon-sm"
                            variant="ghost-muted"
                            aria-label={gt`New thread in group`}
                          />
                        }
                      >
                        <SquarePenIcon />
                      </MenuTrigger>
                    }
                    label={gt`New thread in group`}
                    side="bottom"
                  />
                  <MenuPopup align="end">
                    {singleSection.destinations.map(
                      ({ projectRef, projectLabel, environmentLabel }) => (
                        <MenuItem
                          key={`${projectRef.environmentId}:${projectRef.projectId}`}
                          onClick={() => startThreadInGroup(singleSection.group, projectRef)}
                        >
                          {projectLabel}
                          {environmentLabel ? (
                            <MenuItemDetail>{environmentLabel}</MenuItemDetail>
                          ) : null}
                        </MenuItem>
                      ),
                    )}
                  </MenuPopup>
                </Menu>
              ) : (
                <SharedTooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost-muted"
                      disabled={singleSection.destinations.length === 0}
                      aria-label={gt`New thread in group`}
                      onClick={() => {
                        const [destination] = singleSection.destinations;
                        if (destination) {
                          startThreadInGroup(singleSection.group, destination.projectRef);
                        }
                      }}
                    >
                      <SquarePenIcon />
                    </Button>
                  }
                  label={gt`New thread in group`}
                  side="bottom"
                />
              )}
              <GroupActionsMenu
                group={singleSection.group}
                groupMembers={singleSection.groupMembers}
                pinnedThreads={singleSection.pinnedThreads}
                activeThreads={[...singleSection.activeThreads, ...workingThreads]}
                snoozedThreads={singleSection.snoozedThreads}
                settledThreads={singleSection.settledThreads}
                destinations={singleSection.destinations}
                serverConfigs={serverConfigs}
                timestampFormat={timestampFormat}
                preciseNow={preciseNow}
                buttonSize="icon-sm"
                showNewThreadInMenu={false}
                onNewThread={startThreadInGroup}
                onSnoozeWindow={onSnoozeWindow}
                onReturnGroup={onReturnToMainWindow}
                onTogglePin={toggleGroupPin}
                onToggleSettle={toggleGroupSettle}
                onSnooze={snoozeGroup}
                onWake={wakeGroup}
              />
            </div>
          </>
        ) : (
          <>
            <div className="ml-[var(--workspace-titlebar-content-left)] flex min-w-0 flex-1 items-center gap-1 max-md:ml-1">
              <Menu
                onOpenChange={(open) => {
                  if (open) refreshMultiWindowSnoozePresets();
                }}
              >
                <MenuTrigger
                  render={
                    <Button size="xs" variant="ghost" className="[-webkit-app-region:no-drag]" />
                  }
                >
                  <span className="truncate">{groupsCountLabel}</span>
                  <ChevronDownIcon className="size-3 shrink-0 text-icon-muted" />
                </MenuTrigger>
                <MenuPopup align="start">
                  {groupSections.map((section) => {
                    const canEditGroup =
                      section.groupMembers.length > 0 && canOperateThreads(section.groupMembers);
                    return (
                      <MenuSub key={section.group.id}>
                        <MenuSubTrigger>
                          {section.group.icon ? (
                            <ThreadGroupIcon
                              icon={section.group.icon}
                              className="size-4 shrink-0"
                            />
                          ) : null}
                          <span
                            className="min-w-0 flex-1 truncate"
                            dir={textDirection(section.group.name)}
                          >
                            {section.group.name}
                          </span>
                          <MenuItemDetail>{section.groupMembers.length}</MenuItemDetail>
                        </MenuSubTrigger>
                        <MenuSubPopup>
                          {section.destinations.length > 1 ? (
                            <MenuSub>
                              <MenuSubTrigger>
                                <SquarePenIcon />
                                <T>New thread in group</T>
                              </MenuSubTrigger>
                              <MenuSubPopup>
                                {section.destinations.map(
                                  ({ projectRef, projectLabel, environmentLabel }) => (
                                    <MenuItem
                                      key={`${projectRef.environmentId}:${projectRef.projectId}`}
                                      onClick={() => startThreadInGroup(section.group, projectRef)}
                                    >
                                      {projectLabel}
                                      {environmentLabel ? (
                                        <MenuItemDetail>{environmentLabel}</MenuItemDetail>
                                      ) : null}
                                    </MenuItem>
                                  ),
                                )}
                              </MenuSubPopup>
                            </MenuSub>
                          ) : (
                            <MenuItem
                              disabled={section.destinations.length === 0}
                              onClick={() => {
                                const [destination] = section.destinations;
                                if (destination) {
                                  startThreadInGroup(section.group, destination.projectRef);
                                }
                              }}
                            >
                              <SquarePenIcon />
                              <T>New thread in group</T>
                            </MenuItem>
                          )}
                          <MenuItem onClick={() => onRemoveGroup(section.group.id)}>
                            <SquareArrowDownLeftIcon />
                            <T>Return to main window</T>
                          </MenuItem>
                          <MenuSeparator />
                          <MenuItem
                            disabled={!canEditGroup}
                            onClick={() => {
                              if (checkThreadOperations(section.groupMembers, false, messages)) {
                                openThreadGroupDialog({
                                  kind: "rename",
                                  group: section.group,
                                  threads: section.groupMembers,
                                });
                              }
                            }}
                          >
                            <PencilIcon />
                            <T>Edit group</T>
                          </MenuItem>
                        </MenuSubPopup>
                      </MenuSub>
                    );
                  })}
                  <MenuSeparator />
                  <MenuSub>
                    <MenuSubTrigger>
                      <MoonIcon />
                      <T>Snooze window</T>
                    </MenuSubTrigger>
                    <MenuSubPopup>
                      <SnoozeWindowMenuItems
                        presets={multiWindowSnoozePresets}
                        timestampFormat={timestampFormat}
                        environmentId={members[0]?.environmentId ?? null}
                        onSnoozeWindow={onSnoozeWindow}
                      />
                    </MenuSubPopup>
                  </MenuSub>
                  <MenuItem onClick={onReturnToMainWindow}>
                    <SquareArrowDownLeftIcon />
                    <T>Return all to main window</T>
                  </MenuItem>
                </MenuPopup>
              </Menu>
              <span className="shrink-0 text-xs text-secondary-label tabular-nums">
                {members.length}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]">
              <GroupByToggleButton
                groupByGroups={groupByGroups}
                shortcutLabel={toggleGroupsShortcutLabel}
                onToggle={onToggleGroupByGroups}
              />
              <AddGroupMenuButton availableGroups={availableGroups} onAddGroup={onAddGroup} />
              <Menu
                onOpenChange={(open) => {
                  if (open) refreshMultiWindowSnoozePresets();
                }}
              >
                <SharedTooltipTrigger
                  render={
                    <MenuTrigger
                      render={
                        <Button
                          size="icon-sm"
                          variant="ghost-muted"
                          aria-label={gt`Snooze window`}
                        />
                      }
                    >
                      <MoonIcon />
                    </MenuTrigger>
                  }
                  label={gt`Snooze window`}
                  side="bottom"
                />
                <MenuPopup align="end">
                  <SnoozeWindowMenuItems
                    presets={multiWindowSnoozePresets}
                    timestampFormat={timestampFormat}
                    environmentId={members[0]?.environmentId ?? null}
                    onSnoozeWindow={onSnoozeWindow}
                  />
                </MenuPopup>
              </Menu>
            </div>
          </>
        )}
      </div>

      <SidebarContent className="min-h-full">
        <SidebarGroup className="flex-1" role="presentation">
          <ul
            ref={attachSidebarTree}
            aria-label={listLabel}
            className="flex flex-1 flex-col gap-0.5"
            data-group-popout-sidebar-list={popoutKey}
          >
            {!showGroupedSections ? (
              <>
                <SidebarDraftBlock
                  draftIds={listedDraftIds}
                  routeDraftComposer={routeDraftComposer}
                  terminalLabels={draftTerminalLabels}
                  jumpLabelByDraftId={draftJumpLabelById}
                  projectByKey={projectByKey}
                  projectIconFallbacksByKey={projectIconFallbacksByKey}
                  projectDisplayNameByKey={projectDisplayNameByKey}
                  routeDraftId={activeDraftId}
                  revealRef={revealActiveRow}
                  layout={rowLayout}
                  onNavigateToDraft={selectDraft}
                  onDraftContextMenu={handleDraftContextMenu}
                  onFileDropDraft={handleDraftFileDrop}
                />
                {fullPartition.pinnedThreads.map((thread) => renderThreadRow(thread, "pinned"))}
                {fullPartition.pinnedThreads.length > 0 &&
                fullPartition.activeThreads.length > 0 ? (
                  <li aria-hidden className="mx-2.5 my-1 h-px list-none bg-sidebar-border/60" />
                ) : null}
                {fullPartition.activeThreads.map((thread) => renderThreadRow(thread, "active"))}
              </>
            ) : (
              groupSections.map((section) => {
                const { group, groupMembers, pinnedThreads, activeThreads } = section;
                const rowId = `group:${group.id}`;
                const collapsed = collapsedGroupIds.has(group.id);
                const visibleRows = [...pinnedThreads, ...activeThreads];
                const displayedRows = collapsed
                  ? visibleRows.filter((thread) => threadShellKey(thread) === highlightedThreadKey)
                  : visibleRows;
                const hasActiveThread =
                  highlightedThreadKey !== null &&
                  groupMembers.some((member) => threadShellKey(member) === highlightedThreadKey);
                const tint = groupTintEnabled ? groupIconColor(group.icon) : undefined;
                return (
                  <div key={group.id} className="contents">
                    <GroupSectionHeader
                      group={group}
                      rowId={rowId}
                      collapsed={collapsed}
                      active={hasActiveThread}
                      memberCount={groupMembers.length}
                      tint={tint}
                      onToggle={() => toggleGroupCollapsed(group.id)}
                      onDragStart={
                        groupMembers.length > 0
                          ? (event) => {
                              event.dataTransfer.setData(
                                COMPOSER_THREAD_CONTEXT_DRAG_TYPE,
                                encodeThreadContextDragPayload(
                                  groupMembers.map((member) => ({
                                    environmentId: member.environmentId,
                                    threadId: member.id,
                                    title: member.title.trim() || gt`Thread`,
                                  })),
                                ),
                              );
                              event.dataTransfer.effectAllowed = "copyMove";
                            }
                          : undefined
                      }
                      renderMenu={(onOpenChange) => (
                        <GroupActionsMenu
                          group={group}
                          groupMembers={groupMembers}
                          pinnedThreads={pinnedThreads}
                          activeThreads={activeThreads}
                          snoozedThreads={section.snoozedThreads}
                          settledThreads={section.settledThreads}
                          destinations={section.destinations}
                          serverConfigs={serverConfigs}
                          timestampFormat={timestampFormat}
                          preciseNow={preciseNow}
                          buttonSize="icon-xs"
                          showNewThreadInMenu
                          sidebarActionForId={rowId}
                          onOpenChange={onOpenChange}
                          onNewThread={startThreadInGroup}
                          onReturnGroup={() => onRemoveGroup(group.id)}
                          onTogglePin={toggleGroupPin}
                          onToggleSettle={toggleGroupSettle}
                          onSnooze={snoozeGroup}
                          onWake={wakeGroup}
                        />
                      )}
                    />
                    {!collapsed ? (
                      <SidebarDraftBlock
                        draftIds={listedDraftIdsByGroup.get(group.id) ?? EMPTY_DRAFT_IDS}
                        routeDraftComposer={routeDraftComposer}
                        terminalLabels={draftTerminalLabels}
                        jumpLabelByDraftId={draftJumpLabelById}
                        projectByKey={projectByKey}
                        projectIconFallbacksByKey={projectIconFallbacksByKey}
                        projectDisplayNameByKey={projectDisplayNameByKey}
                        routeDraftId={activeDraftId}
                        revealRef={revealActiveRow}
                        layout={rowLayout}
                        onNavigateToDraft={selectDraft}
                        onDraftContextMenu={handleDraftContextMenu}
                        onFileDropDraft={handleDraftFileDrop}
                      />
                    ) : null}
                    {displayedRows.map((thread, index) =>
                      renderThreadRow(thread, thread.pinnedAt != null ? "pinned" : "active", {
                        navigationParent: rowId,
                        lastInGroup: collapsed || index === displayedRows.length - 1,
                        activeGroup: hasActiveThread,
                        groupTint: tint,
                      }),
                    )}
                  </div>
                );
              })
            )}
            {workingThreads.length > 0 ? (
              <>
                <li className="mx-0.5 mt-auto pt-1.5 list-none">
                  <CollapsibleSectionHeader
                    data-sidebar-row="shelf:working"
                    expanded={workingShelfExpanded}
                    onClick={() => setWorkingShelfExpanded((open) => !open)}
                    accessory={
                      <span className="font-normal tabular-nums">{workingThreads.length}</span>
                    }
                  >
                    <T context="sidebar section">Working</T>
                  </CollapsibleSectionHeader>
                </li>
                {shelves.visibleWorkingThreads.map((thread) => renderThreadRow(thread, "working"))}
              </>
            ) : null}
            {snoozedThreads.length > 0 ? (
              <>
                <li
                  className={cn(
                    "mx-0.5 list-none",
                    workingThreads.length === 0 ? "mt-auto pt-1.5" : "mt-1.5",
                  )}
                >
                  <CollapsibleSectionHeader
                    data-sidebar-row="shelf:snoozed"
                    expanded={snoozedShelfExpanded}
                    onClick={() => setSnoozedShelfExpanded((open) => !open)}
                    accessory={
                      <span className="font-normal tabular-nums">{snoozedThreads.length}</span>
                    }
                  >
                    <T>Snoozed</T>
                  </CollapsibleSectionHeader>
                </li>
                {shelves.visibleSnoozedThreads.map((thread) => renderThreadRow(thread, "snoozed"))}
              </>
            ) : null}
            {settledThreads.length > 0 ? (
              <>
                <li
                  className={cn(
                    "mx-0.5 list-none",
                    workingThreads.length + snoozedThreads.length === 0
                      ? "mt-auto pt-1.5"
                      : "mt-1.5",
                  )}
                >
                  <CollapsibleSectionHeader
                    data-sidebar-row="shelf:settled"
                    expanded={settledShelfExpanded}
                    onClick={() => setSettledShelfExpanded((open) => !open)}
                    accessory={
                      <span className="font-normal tabular-nums">{settledThreads.length}</span>
                    }
                  >
                    <T>Settled</T>
                  </CollapsibleSectionHeader>
                </li>
                {shelves.renderedSettledThreads.map((thread) => renderThreadRow(thread, "settled"))}
              </>
            ) : null}
          </ul>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter>
        <div className={cn(isElectron && "drag-region")}>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                className="[-webkit-app-region:no-drag]"
                onClick={onReturnToMainWindow}
              >
                <SquareArrowDownLeftIcon />
                <span>
                  {groups.length > 1 ? (
                    <T>Return all to main window</T>
                  ) : (
                    <T>Return to main window</T>
                  )}
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </div>
      </SidebarFooter>
    </>
  );
}
