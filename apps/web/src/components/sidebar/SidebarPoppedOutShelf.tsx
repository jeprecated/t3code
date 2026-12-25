import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuItem, ContextMenuSource } from "@t3tools/contracts/ipc";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { T, useGT, useMessages } from "gt-react";
import { MoonIcon, SquareArrowDownLeftIcon, SquareArrowOutUpRightIcon } from "lucide-react";
import { useState } from "react";

import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { readLocalApi } from "../../localApi";
import { readThreadOwnerGroup, readThreadShell } from "../../state/entities";
import { textDirection } from "../../textDirection";
import {
  returnGroupFromPopout,
  revealOrWakeGroupPopoutByKey,
  revealOrWakeThreadPopout,
} from "../../threadPopoutActions";
import {
  closeGroupPopoutWindow,
  findSingleThreadPopout,
  isSnoozedPopout,
  setSnoozedPopoutUntil,
  snoozePopoutByKey,
  type AnyGroupThreadPopout,
  type AnyThreadPopout,
  type GroupPopoutTarget,
} from "../../threadPopoutStore";
import { cn } from "../../lib/utils";
import {
  COMPOSER_THREAD_CONTEXT_DRAG_TYPE,
  encodeThreadContextDragPayload,
} from "../chat/composerMentionDrag";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import { ThreadGroupIcon } from "../ProjectFavicon";
import {
  pickSnoozePreset,
  resolveSnoozePresets,
  snoozeWakeLabel,
  type SnoozePreset,
} from "../Sidebar.snooze";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Menu, MenuItem, MenuItemDetail, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

function resolveGroupTargetInWindow(
  popout: AnyGroupThreadPopout,
  groupId: string,
  listedThreads: ReadonlyArray<EnvironmentThreadShell>,
): GroupPopoutTarget | undefined {
  if (popout.groups.length <= 1) return undefined;
  const active = popout.activeTarget;
  if (active !== null) {
    if (active.kind === "draft") {
      const session = useComposerDraftStore.getState().getDraftSession(active.draftId);
      if (session?.group?.id === groupId) return undefined;
    } else if (readThreadOwnerGroup(active.threadRef)?.id === groupId) {
      return undefined;
    }
  }
  const members = listedThreads.filter(
    (thread) => thread.archivedAt === null && thread.group?.id === groupId,
  );
  const preferred =
    members.find(
      (thread) =>
        thread.settledOverride !== "settled" &&
        !findSingleThreadPopout(scopeThreadRef(thread.environmentId, thread.id)),
    ) ??
    members.find((thread) => thread.settledOverride !== "settled") ??
    members[0];
  if (preferred) {
    return { kind: "server", threadRef: scopeThreadRef(preferred.environmentId, preferred.id) };
  }
  const drafts = Object.entries(useComposerDraftStore.getState().draftThreadsByThreadKey)
    .filter(([, session]) => session.promotedTo == null && session.group?.id === groupId)
    .toSorted(([, left], [, right]) => right.createdAt.localeCompare(left.createdAt));
  const firstDraft = drafts[0];
  if (firstDraft) {
    const [draftId, session] = firstDraft;
    return {
      kind: "draft",
      draftId: DraftId.make(draftId),
      threadRef: scopeThreadRef(session.environmentId, session.threadId),
    };
  }
  return undefined;
}

function SnoozePopoutMenuButton(props: {
  readonly rowId: string;
  readonly testId: string;
  readonly ariaLabel: string;
  readonly environmentId: EnvironmentId | null;
  readonly timestampFormat: TimestampFormat;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSnooze: (snoozedUntil: string | null) => void;
}) {
  const { rowId, testId, ariaLabel, environmentId, timestampFormat, open, onOpenChange, onSnooze } =
    props;
  const gt = useGT();
  const messages = useMessages();
  const [presets, setPresets] = useState<readonly SnoozePreset[]>([]);

  return (
    <Menu
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          setPresets(resolveSnoozePresets(new Date(), timestampFormat, environmentId, messages));
        }
        onOpenChange(nextOpen);
      }}
    >
      <SharedTooltipTrigger
        label={gt`Snooze window`}
        render={
          <MenuTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                data-sidebar-action-for={rowId}
                data-testid={testId}
                aria-label={ariaLabel}
                onClick={(event) => event.stopPropagation()}
              />
            }
          >
            <MoonIcon />
          </MenuTrigger>
        }
      />
      <MenuPopup align="end" onClick={(event) => event.stopPropagation()}>
        <MenuItem onClick={() => onSnooze(null)}>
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
              if (choice) onSnooze(choice.snoozedUntil);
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
            if (choice) onSnooze(choice.snoozedUntil);
          }}
        >
          <T>Custom…</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

export function SidebarPoppedOutShelf(props: {
  readonly popouts: ReadonlyArray<AnyThreadPopout>;
  readonly listedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly liveGroupById: ReadonlyMap<string, ThreadGroup>;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly anchorBottom: boolean;
  readonly onReturnThread: (threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const nowMinute = useNowMinute();
  const nowIso = `${nowMinute}:00.000Z`;
  const [openSnoozeMenuRowId, setOpenSnoozeMenuRowId] = useState<string | null>(null);
  const {
    popouts,
    listedThreads,
    liveGroupById,
    expanded,
    onToggle,
    anchorBottom,
    onReturnThread,
  } = props;
  if (popouts.length === 0) return null;

  const totalEntryCount = popouts.reduce(
    (sum, popout) => sum + (popout.kind === "group" ? popout.groups.length : 1),
    0,
  );

  const memberCountByGroupId = new Map<string, number>();
  const firstEnvironmentByGroupId = new Map<string, EnvironmentId>();
  const threadByKey = new Map<string, EnvironmentThreadShell>();
  if (expanded) {
    for (const thread of listedThreads) {
      threadByKey.set(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)), thread);
      if (thread.archivedAt === null && thread.group != null) {
        memberCountByGroupId.set(
          thread.group.id,
          (memberCountByGroupId.get(thread.group.id) ?? 0) + 1,
        );
        if (!firstEnvironmentByGroupId.has(thread.group.id)) {
          firstEnvironmentByGroupId.set(thread.group.id, thread.environmentId);
        }
      }
    }
  }

  const buildSnoozeSubmenuItem = (
    presets: ReadonlyArray<SnoozePreset>,
    label: string,
  ): ContextMenuItem<string> => ({
    id: "snooze-window",
    label,
    children: [
      { id: "snooze-window:indefinite", label: gt`Until I open it` },
      ...presets.map((preset, index) => ({
        id: `snooze-window:${preset.id}`,
        label: preset.label,
        detail: preset.whenLabel,
        ...(index === 0 ? { separatorBefore: true } : {}),
      })),
      { id: "snooze-window:custom", label: gt`Custom…`, separatorBefore: true },
    ],
  });

  const handleSnoozeContextChoice = async (
    choiceId: string,
    presets: ReadonlyArray<SnoozePreset>,
    environmentId: EnvironmentId | null,
    apply: (snoozedUntil: string | null) => void,
  ) => {
    const suffix = choiceId.slice("snooze-window:".length);
    if (suffix === "indefinite") {
      apply(null);
      return;
    }
    const picked =
      suffix === "custom"
        ? await requestCustomSnooze({ target: "window" })
        : pickSnoozePreset(presets, suffix, timestampFormat, environmentId, messages, "window");
    if (picked) apply(picked.snoozedUntil);
  };

  const showGroupContextMenu = (
    popout: AnyGroupThreadPopout,
    groupId: string,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => {
    const api = readLocalApi();
    if (!api) return;
    const snoozed = isSnoozedPopout(popout);
    const environmentId =
      firstEnvironmentByGroupId.get(groupId) ??
      popout.activeTarget?.threadRef.environmentId ??
      null;
    const presets = resolveSnoozePresets(new Date(), timestampFormat, environmentId, messages);
    void (async () => {
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          [
            {
              id: "show-window",
              label: snoozed ? gt`Open window` : gt`Show window`,
            },
            buildSnoozeSubmenuItem(presets, snoozed ? gt`Snooze until` : gt`Snooze window`),
            { id: "return-group", label: gt`Return group here` },
            ...(popout.groups.length > 1
              ? [{ id: "return-window", label: gt`Return all groups in window` }]
              : []),
          ],
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      if (clicked.value.startsWith("snooze-window:")) {
        await handleSnoozeContextChoice(clicked.value, presets, environmentId, (snoozedUntil) => {
          if (snoozed) setSnoozedPopoutUntil(popout.key, snoozedUntil);
          else snoozePopoutByKey(popout.key, snoozedUntil);
        });
        return;
      }
      switch (clicked.value) {
        case "show-window":
          revealOrWakeGroupPopoutByKey(
            popout.key,
            resolveGroupTargetInWindow(popout, groupId, listedThreads),
            messages,
          );
          return;
        case "return-group":
          returnGroupFromPopout(groupId);
          return;
        case "return-window":
          closeGroupPopoutWindow(popout.key);
          return;
      }
    })();
  };

  const showThreadContextMenu = (
    popout: Extract<AnyThreadPopout, { readonly kind: "thread" }>,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => {
    const api = readLocalApi();
    if (!api) return;
    const snoozed = isSnoozedPopout(popout);
    const environmentId = popout.threadRef.environmentId;
    const presets = resolveSnoozePresets(new Date(), timestampFormat, environmentId, messages);
    void (async () => {
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          [
            {
              id: "show-window",
              label: snoozed ? gt`Open window` : gt`Show window`,
            },
            buildSnoozeSubmenuItem(presets, snoozed ? gt`Snooze until` : gt`Snooze window`),
            { id: "return-thread", label: gt`Return thread here` },
          ],
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      if (clicked.value.startsWith("snooze-window:")) {
        await handleSnoozeContextChoice(clicked.value, presets, environmentId, (snoozedUntil) => {
          if (snoozed) setSnoozedPopoutUntil(popout.key, snoozedUntil);
          else snoozePopoutByKey(popout.key, snoozedUntil);
        });
        return;
      }
      switch (clicked.value) {
        case "show-window":
          revealOrWakeThreadPopout(popout.threadRef, messages);
          return;
        case "return-thread":
          onReturnThread(popout.threadRef);
          return;
      }
    })();
  };

  return (
    <>
      <li
        data-thread-selection-safe
        data-testid="sidebar-popped-out-header"
        className={cn("relative mx-0.5 h-8 list-none", anchorBottom && "mt-auto")}
      >
        <CollapsibleSectionHeader
          data-sidebar-row="shelf:popped-out"
          data-testid="sidebar-popped-out-shelf-toggle"
          onClick={onToggle}
          expanded={expanded}
          tone="muted"
          accessory={<span className="font-normal tabular-nums">{totalEntryCount}</span>}
        >
          {gt({ context: "sidebar section" })`Popped out`}
        </CollapsibleSectionHeader>
      </li>
      {expanded
        ? popouts.flatMap((popout) => {
            const snoozed: boolean = isSnoozedPopout(popout);
            const wakeLabel =
              isSnoozedPopout(popout) && popout.snoozedUntil
                ? snoozeWakeLabel(popout.snoozedUntil, { now: nowIso }, messages)
                : null;
            if (popout.kind === "group") {
              return popout.groups.map((group) => {
                const liveGroup = liveGroupById.get(group.id) ?? group;
                const memberCount = memberCountByGroupId.get(group.id) ?? 0;
                const groupEnvironmentId =
                  firstEnvironmentByGroupId.get(group.id) ??
                  popout.activeTarget?.threadRef.environmentId ??
                  null;
                const groupMembers = listedThreads.filter(
                  (thread) => thread.archivedAt === null && thread.group?.id === group.id,
                );
                const rowId = `popped-out:group:${group.id}`;
                const snoozeMenuOpen = openSnoozeMenuRowId === rowId;
                return (
                  <li
                    key={`popped-out:group:${popout.key}:${group.id}`}
                    data-thread-selection-safe
                    data-testid={`sidebar-popped-out-group-${group.id}`}
                    data-popout-snoozed={snoozed ? "true" : undefined}
                    draggable={groupMembers.length > 0}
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
                    className="group/popout-row relative flex h-8 shrink-0 list-none items-center"
                    onContextMenu={(event) => {
                      event.preventDefault();
                      showGroupContextMenu(
                        popout,
                        group.id,
                        { x: event.clientX, y: event.clientY },
                        contextMenuSourceOf(event),
                      );
                    }}
                  >
                    <button
                      type="button"
                      data-sidebar-row={rowId}
                      data-sidebar-parent="shelf:popped-out"
                      onClick={() =>
                        revealOrWakeGroupPopoutByKey(
                          popout.key,
                          resolveGroupTargetInWindow(popout, group.id, listedThreads),
                          messages,
                        )
                      }
                      className={cn(
                        "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md ps-2 pe-2.5 any-pointer-coarse:pe-8 text-left text-xs font-medium text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        snoozed && "opacity-75 hover:opacity-100",
                      )}
                    >
                      {liveGroup.icon ? (
                        <ThreadGroupIcon icon={liveGroup.icon} className="size-3.5 shrink-0" />
                      ) : (
                        <SquareArrowOutUpRightIcon
                          aria-hidden
                          className="size-3.5 shrink-0 text-icon-muted"
                        />
                      )}
                      <span className="min-w-0 flex-1 truncate" dir={textDirection(liveGroup.name)}>
                        {liveGroup.name}
                      </span>
                      {snoozed || memberCount > 0 ? (
                        <span
                          className={cn(
                            "inline-flex shrink-0 items-center gap-1 text-xs font-normal text-secondary-label tabular-nums not-any-pointer-coarse:group-has-[[data-sidebar-action-for]:focus-visible]/popout-row:opacity-0 not-any-pointer-coarse:group-any-hover/popout-row:opacity-0",
                            snoozeMenuOpen && "opacity-0",
                          )}
                        >
                          {snoozed ? (
                            <span className="inline-flex items-center gap-0.5 text-2xs text-secondary-label">
                              <MoonIcon
                                aria-label={
                                  wakeLabel ? gt`Wakes ${{ when: wakeLabel }}` : gt`Window snoozed`
                                }
                                className="size-3 shrink-0 text-icon-muted"
                              />
                              {wakeLabel ? <span>{wakeLabel}</span> : null}
                            </span>
                          ) : null}
                          {memberCount > 0 ? memberCount : null}
                        </span>
                      ) : null}
                    </button>
                    <span
                      className={cn(
                        "absolute top-0 right-0.5 bottom-0 flex items-center gap-0.5 opacity-0 group-any-hover/popout-row:opacity-100 has-[:focus-visible]:opacity-100 any-pointer-coarse:opacity-100 sm:right-1",
                        snoozeMenuOpen && "opacity-100",
                      )}
                    >
                      {!snoozed ? (
                        <SnoozePopoutMenuButton
                          rowId={rowId}
                          testId={`sidebar-popped-out-snooze-group-${group.id}`}
                          ariaLabel={gt`Snooze ${{ name: liveGroup.name }} window`}
                          environmentId={groupEnvironmentId}
                          timestampFormat={timestampFormat}
                          open={snoozeMenuOpen}
                          onOpenChange={(nextOpen) =>
                            setOpenSnoozeMenuRowId(nextOpen ? rowId : null)
                          }
                          onSnooze={(snoozedUntil) => snoozePopoutByKey(popout.key, snoozedUntil)}
                        />
                      ) : null}
                      <SharedTooltipTrigger
                        label={gt`Return group to main window`}
                        render={
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost-muted"
                            data-sidebar-action-for={rowId}
                            data-testid={`sidebar-popped-out-return-group-${group.id}`}
                            aria-label={gt`Return ${{ name: liveGroup.name }} to main window`}
                            onClick={(event) => {
                              event.stopPropagation();
                              returnGroupFromPopout(group.id);
                            }}
                          />
                        }
                      >
                        <SquareArrowDownLeftIcon />
                      </SharedTooltipTrigger>
                    </span>
                  </li>
                );
              });
            }
            const thread = threadByKey.get(popout.key) ?? readThreadShell(popout.threadRef);
            const title = thread?.title ?? gt`Thread`;
            const rowId = `popped-out:thread:${popout.key}`;
            const snoozeMenuOpen = openSnoozeMenuRowId === rowId;
            return [
              <li
                key={rowId}
                data-thread-selection-safe
                data-testid={`sidebar-popped-out-thread-${popout.threadRef.threadId}`}
                data-popout-snoozed={snoozed ? "true" : undefined}
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.setData(
                    COMPOSER_THREAD_CONTEXT_DRAG_TYPE,
                    encodeThreadContextDragPayload([
                      {
                        environmentId: popout.threadRef.environmentId,
                        threadId: popout.threadRef.threadId,
                        title: title.trim() || gt`Thread`,
                      },
                    ]),
                  );
                  event.dataTransfer.effectAllowed = "copyMove";
                }}
                className="group/popout-row relative flex h-8 shrink-0 list-none items-center"
                onContextMenu={(event) => {
                  event.preventDefault();
                  showThreadContextMenu(
                    popout,
                    { x: event.clientX, y: event.clientY },
                    contextMenuSourceOf(event),
                  );
                }}
              >
                <button
                  type="button"
                  data-sidebar-row={rowId}
                  data-sidebar-parent="shelf:popped-out"
                  onClick={() => revealOrWakeThreadPopout(popout.threadRef, messages)}
                  className={cn(
                    "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md ps-2 pe-2.5 any-pointer-coarse:pe-8 text-left text-xs font-medium text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    snoozed && "opacity-75 hover:opacity-100",
                  )}
                >
                  <SquareArrowOutUpRightIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-icon-muted"
                  />
                  <span className="min-w-0 flex-1 truncate" dir={textDirection(title)}>
                    {title}
                  </span>
                  {snoozed ? (
                    <span
                      className={cn(
                        "inline-flex shrink-0 items-center gap-0.5 text-2xs font-normal text-secondary-label tabular-nums not-any-pointer-coarse:group-has-[[data-sidebar-action-for]:focus-visible]/popout-row:opacity-0 not-any-pointer-coarse:group-any-hover/popout-row:opacity-0",
                        snoozeMenuOpen && "opacity-0",
                      )}
                    >
                      <MoonIcon
                        aria-label={
                          wakeLabel ? gt`Wakes ${{ when: wakeLabel }}` : gt`Window snoozed`
                        }
                        className="size-3 shrink-0 text-icon-muted"
                      />
                      {wakeLabel ? <span>{wakeLabel}</span> : null}
                    </span>
                  ) : null}
                </button>
                <span
                  className={cn(
                    "absolute top-0 right-0.5 bottom-0 flex items-center gap-0.5 opacity-0 group-any-hover/popout-row:opacity-100 has-[:focus-visible]:opacity-100 any-pointer-coarse:opacity-100 sm:right-1",
                    snoozeMenuOpen && "opacity-100",
                  )}
                >
                  {!snoozed ? (
                    <SnoozePopoutMenuButton
                      rowId={rowId}
                      testId={`sidebar-popped-out-snooze-thread-${popout.threadRef.threadId}`}
                      ariaLabel={gt`Snooze ${{ title }} window`}
                      environmentId={popout.threadRef.environmentId}
                      timestampFormat={timestampFormat}
                      open={snoozeMenuOpen}
                      onOpenChange={(nextOpen) => setOpenSnoozeMenuRowId(nextOpen ? rowId : null)}
                      onSnooze={(snoozedUntil) => snoozePopoutByKey(popout.key, snoozedUntil)}
                    />
                  ) : null}
                  <SharedTooltipTrigger
                    label={gt`Return thread to main window`}
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-muted"
                        data-sidebar-action-for={rowId}
                        data-testid={`sidebar-popped-out-return-thread-${popout.threadRef.threadId}`}
                        aria-label={gt`Return ${{ title }} to main window`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onReturnThread(popout.threadRef);
                        }}
                      />
                    }
                  >
                    <SquareArrowDownLeftIcon />
                  </SharedTooltipTrigger>
                </span>
              </li>,
            ];
          })
        : null}
    </>
  );
}
