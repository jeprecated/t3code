import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { isAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import {
  CommandId,
  isListedThreadLineage,
  type ChatAttachment,
  type MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ThreadShell,
  type RunId,
  type ServerSettingsError,
  TextGenerationError,
  type ThreadGroup,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import type { OrchestratorV2Error } from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { forkInheritedRunOrdinals, ProjectionStoreThreadNotFoundError } from "./ProjectionStore.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

import { formatThreadTitleContext } from "@t3tools/provider-core/server/threadTitleContext";
import { timeoutResponse } from "@t3tools/provider-core/server/textGenerationOperations";

export class ThreadTitleRegenerationService extends Context.Service<
  ThreadTitleRegenerationService,
  {
    readonly execute: (input: {
      readonly threadId: ThreadId;
      readonly requestId: CommandId;
      readonly kind:
        | {
            readonly type: "initial";
            readonly messageId: MessageId;
            readonly keepTitle?: boolean | undefined;
          }
        | { readonly type: "regenerate" };
    }) => Effect.Effect<
      void,
      | OrchestratorV2Error
      | ProjectStore.ProjectStoreV2Error
      | ServerSettingsError
      | ThreadManagementService.ThreadManagementProviderInstanceDisabledError
    >;
  }
>()("t3/orchestration-v2/ThreadTitleRegenerationService") {}

type Outcome =
  | {
      readonly status: "renamed";
      readonly title: string;
      readonly matchedGroup?: ThreadGroup | undefined;
    }
  | { readonly status: "unchanged"; readonly matchedGroup?: ThreadGroup | undefined }
  | { readonly status: "failed"; readonly message: string };

const MAX_AUTO_GROUP_CANDIDATES = 50;

function collectExistingThreadGroups(
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
): ReadonlyArray<ThreadGroup> {
  const byId = new Map<string, { group: ThreadGroup; latestActivityAt: string }>();
  for (const thread of threads) {
    if (thread.deletedAt != null || thread.archivedAt !== null || thread.group == null) continue;
    const activityAt = String(thread.latestUserMessageAt ?? thread.updatedAt ?? thread.createdAt);
    const existing = byId.get(thread.group.id);
    if (!existing) {
      byId.set(thread.group.id, { group: thread.group, latestActivityAt: activityAt });
    } else {
      if (!existing.group.icon && thread.group.icon) existing.group = thread.group;
      if (activityAt > existing.latestActivityAt) existing.latestActivityAt = activityAt;
    }
  }
  return [...byId.values()]
    .toSorted((left, right) => right.latestActivityAt.localeCompare(left.latestActivityAt))
    .slice(0, MAX_AUTO_GROUP_CANDIDATES)
    .map((entry) => entry.group);
}

function matchExistingThreadGroup(
  existingGroups: ReadonlyArray<ThreadGroup>,
  rawName: string | null | undefined,
): ThreadGroup | undefined {
  const trimmed = rawName?.trim();
  if (!trimmed) return undefined;
  const exact = existingGroups.find((group) => group.name.trim() === trimmed);
  if (exact !== undefined) return exact;
  const lower = trimmed.toLowerCase();
  return existingGroups.find((group) => group.name.trim().toLowerCase() === lower);
}

const MAX_FAILURE_MESSAGE_LENGTH = 300;
// Bounds all initial-title attempts; runners otherwise wait minutes each, keeping the shimmer on.
const INITIAL_TITLE_TIMEOUT = "45 seconds";
const isTextGenerationError = Schema.is(TextGenerationError);
const isProjectionStoreThreadNotFoundError = Schema.is(ProjectionStoreThreadNotFoundError);
// An auth, permission or quota refusal fails the same way on every attempt.
const PROVIDER_REFUSAL = /\b(?:40[13]|forbidden|unauthori[sz]ed|quota|usage limit)\b/iu;

const isRetryableFailure = (error: unknown) =>
  !(isTextGenerationError(error) && PROVIDER_REFUSAL.test(error.detail));

function failureMessage(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  const lines = isTextGenerationError(error)
    ? error.detail
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
    : [];
  const detail = lines.at(-1);
  if (detail === undefined) return "Title generation failed.";
  if (detail.length <= MAX_FAILURE_MESSAGE_LENGTH) return detail;
  const keep = MAX_FAILURE_MESSAGE_LENGTH - 1;
  const last = detail.charCodeAt(keep - 1);
  const end = keep - (last >= 0xd800 && last <= 0xdbff ? 1 : 0);
  return `${detail.slice(0, end)}…`;
}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const fileSystem = yield* FileSystem.FileSystem;

  const complete = (input: {
    readonly threadId: ThreadId;
    readonly requestId: CommandId;
    readonly kind: { readonly type: "initial" | "regenerate" };
    readonly outcome: Outcome;
  }) =>
    threads
      .dispatch({
        type: "thread.title.regeneration.complete",
        commandId: CommandId.make(`${input.requestId}:title-complete`),
        threadId: input.threadId,
        requestId: input.requestId,
        ...(input.outcome.status === "renamed" ? { title: input.outcome.title } : {}),
        ...(input.kind.type === "regenerate"
          ? {
              outcome: {
                status: input.outcome.status,
                ...(input.outcome.status === "failed" ? { message: input.outcome.message } : {}),
              },
            }
          : {}),
      })
      .pipe(Effect.asVoid);

  const messagesThroughRun = Effect.fn("ThreadTitleRegenerationService.messagesThroughRun")(
    function* (threadId: ThreadId, runId: RunId, forkCreatedAt: DateTime.Utc) {
      const source = yield* threads.getThreadRecords(threadId, ["messages", "runs"], {
        messageRoles: ["user", "assistant"],
      });
      const ordinals = forkInheritedRunOrdinals(source.runs, forkCreatedAt);
      const forkOrdinal = ordinals.get(runId);
      if (forkOrdinal === undefined) return undefined;
      const messages = source.messages.filter((message) => {
        if (message.streaming) return false;
        if (message.runId === null) return source.thread.historyOrigin === "v1_import";
        return (ordinals.get(message.runId) ?? Infinity) <= forkOrdinal;
      });
      return { thread: source.thread, messages };
    },
  );

  // A fork starts with no messages of its own, so its subject lives in the history it inherited.
  const forkSource = Effect.fn("ThreadTitleRegenerationService.forkSource")(function* (
    thread: OrchestrationV2AppThread,
  ) {
    let title: string | undefined;
    const history: Array<ReadonlyArray<OrchestrationV2ConversationMessage>> = [];
    const seen = new Set([thread.id]);
    let current = thread;
    while (
      current.forkedFrom?.type === "run" &&
      current.lineage.sideChat !== true &&
      !seen.has(current.forkedFrom.threadId)
    ) {
      const { threadId, runId } = current.forkedFrom;
      seen.add(threadId);
      const source = yield* messagesThroughRun(threadId, runId, current.createdAt);
      if (source === undefined) break;
      history.push(source.messages);
      title ??= source.thread.title;
      current = source.thread;
    }
    const context = formatThreadTitleContext(history.reverse().flat());
    return title === undefined || context.message.length === 0
      ? undefined
      : { title, history: context.message };
  });

  const execute: ThreadTitleRegenerationService["Service"]["execute"] = Effect.fn(
    "ThreadTitleRegenerationService.execute",
  )(function* (input) {
    const keepTitle = input.kind.type === "initial" && input.kind.keepTitle === true;
    const outcome: Outcome | { readonly status: "stale" } = yield* Effect.gen(function* () {
      const projection = yield* threads.getThreadRecords(
        input.threadId,
        ["messages"],
        input.kind.type === "initial"
          ? { messageIds: [input.kind.messageId] }
          : { messageRoles: ["user", "assistant"] },
      );
      if (!keepTitle && projection.thread.titleRegeneration?.requestId !== input.requestId) {
        return { status: "stale" as const };
      }

      const project = yield* projects.get(projection.thread.projectId);
      if (Option.isNone(project)) {
        return { status: "failed" as const, message: "This thread's project no longer exists." };
      }

      let context: {
        readonly message: string;
        readonly attachments: ReadonlyArray<ChatAttachment>;
      };
      if (input.kind.type === "initial") {
        const messageId = input.kind.messageId;
        const message = projection.messages.find(
          (candidate) => candidate.id === messageId && !candidate.streaming,
        );
        context =
          message === undefined
            ? { message: "", attachments: [] }
            : {
                message: isAttachmentOnlyBootstrapPrompt(message.text) ? "" : message.text,
                attachments: message.attachments,
              };
      } else {
        context = formatThreadTitleContext(
          projection.messages.filter((message) => !message.streaming),
        );
      }
      // A deleted source should not cost the fork its title.
      const inherited = yield* forkSource(projection.thread).pipe(
        Effect.catchTags({
          OrchestratorProjectionError: (error) =>
            isProjectionStoreThreadNotFoundError(error.cause)
              ? Effect.undefined
              : Effect.fail(error),
        }),
      );
      if (
        context.message.length === 0 &&
        context.attachments.length === 0 &&
        inherited === undefined
      ) {
        return {
          status: "failed" as const,
          message: "This thread has no messages to title yet.",
        };
      }
      const rawSettings = yield* serverSettings.getSettings;
      const settings = resolveProjectSettings(rawSettings, projection.thread.projectId).settings;
      const shouldAutoGroup =
        input.kind.type === "initial" &&
        rawSettings.threadGroupsEnabled &&
        projection.thread.group == null &&
        settings.threadGroupingInstructions.trim().length > 0 &&
        isListedThreadLineage(projection.thread.lineage) &&
        projection.thread.delegatedFrom == null &&
        projection.thread.workflowRun == null;
      const existingGroups = shouldAutoGroup
        ? collectExistingThreadGroups(
            (yield* threads.getShellSnapshot({ location: "active" })).threads,
          )
        : [];
      if (keepTitle && existingGroups.length === 0) return { status: "stale" as const };
      const hostName =
        existingGroups.length > 0
          ? rawSettings.environmentName.trim() || (yield* HostProcess.Hostname).trim()
          : "";
      // Storage cleanup removes worktrees but keeps the path; CLIs cannot spawn in a missing cwd.
      const worktreePath = projection.thread.worktreePath;
      const worktreeExists =
        worktreePath !== null &&
        (yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)));
      const result = yield* textGeneration.generateThreadTitle({
        cwd: worktreeExists ? worktreePath : project.value.workspaceRoot,
        message: keepTitle
          ? `${projection.thread.title}\n\n${context.message}`.trim()
          : context.message,
        projectTitle: project.value.title,
        attachments: context.attachments,
        ...(input.kind.type === "regenerate" ? { previousTitle: projection.thread.title } : {}),
        ...(inherited === undefined ? {} : { forkSource: inherited }),
        instructions: settings.threadTitleInstructions,
        ...(existingGroups.length > 0
          ? {
              grouping: {
                instructions: settings.threadGroupingInstructions,
                existingGroups: existingGroups.map((group) => group.name),
                ...(hostName.length > 0 ? { environmentName: hostName } : {}),
                workspacePath: project.value.workspaceRoot,
              },
            }
          : {}),
        modelSelection: settings.textGenerationModelSelection,
        projectId: projection.thread.projectId,
      });
      const matchedGroup =
        existingGroups.length > 0
          ? matchExistingThreadGroup(existingGroups, result.group)
          : undefined;
      const generatedTitle = result.title.trim();
      return generatedTitle === "New thread" ||
        (input.kind.type === "regenerate" && generatedTitle === projection.thread.title.trim())
        ? { status: "unchanged" as const, ...(matchedGroup ? { matchedGroup } : {}) }
        : {
            status: "renamed" as const,
            title: result.title,
            ...(matchedGroup ? { matchedGroup } : {}),
          };
    }).pipe(
      Effect.retry({
        times: input.kind.type === "initial" ? 2 : 0,
        schedule: Schedule.exponential("2 seconds"),
        while: isRetryableFailure,
      }),
      timeoutResponse({
        operation: "generateThreadTitle",
        responseTimeout: input.kind.type === "initial" ? INITIAL_TITLE_TIMEOUT : undefined,
      }),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Thread title generation failed", {
              threadId: input.threadId,
              requestId: input.requestId,
              cause,
            }).pipe(Effect.as({ status: "failed" as const, message: failureMessage(cause) })),
      ),
    );

    if (outcome.status === "stale") {
      return;
    }
    if (!keepTitle) yield* complete({ ...input, outcome });
    if (outcome.status !== "failed" && outcome.matchedGroup !== undefined) {
      yield* threads
        .dispatch({
          type: "thread.group.set",
          commandId: CommandId.make(`${input.requestId}:auto-group`),
          threadId: input.threadId,
          group: outcome.matchedGroup,
          expectedGroup: null,
        })
        .pipe(
          Effect.asVoid,
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logDebug("Skipped auto-grouping thread after initial title generation", {
                  threadId: input.threadId,
                  requestId: input.requestId,
                  groupId: outcome.matchedGroup?.id,
                  cause,
                }),
          ),
        );
    }
  });

  return ThreadTitleRegenerationService.of({ execute });
});

export const layer = Layer.effect(ThreadTitleRegenerationService, make);
