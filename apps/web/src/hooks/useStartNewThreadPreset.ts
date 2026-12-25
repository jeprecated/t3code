import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { NewThreadPreset } from "@t3tools/contracts/settings";
import { getMessages, msg, type Msg } from "gt-react";

import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "../composerDraftStore";
import { resolveNewThreadPresetStart } from "../newThreadPresets";
import { resolveThreadActionProjectRef } from "../lib/chatThreadActions";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProject, readProjects } from "../state/entities";
import { useEnvironments } from "../state/environments";
import { environmentServerConfigsAtom, newThreadPresetsEnvironmentIdAtom } from "../state/server";
import { useHandleNewThread } from "./useHandleNewThread";
import { useScratchProject } from "./useScratchProject";

type NewThreadContext = Pick<
  ReturnType<typeof useHandleNewThread>,
  "activeDraftThread" | "defaultProjectRef" | "handleNewThread"
> & { readonly activeThread: ReturnType<typeof useHandleNewThread>["activeThread"] | undefined };

interface PresetEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connection: { readonly phase: string };
}

/**
 * Starts a draft from a preset. Everything is read when a preset starts, so
 * keyboard commands outside React (shortcuts/chatRouteCommands) can use it too.
 */
export function createStartNewThreadPreset(input: {
  readonly context: () => NewThreadContext;
  readonly scratch: Pick<
    ReturnType<typeof useScratchProject>,
    "scratchEnvironmentId" | "scratchWorkspaceRootFor" | "openScratchProject"
  >;
  /** Where presets live (the primary, else this machine's service); "current" without a thread. */
  readonly homeEnvironmentId: () => EnvironmentId | null;
  readonly environments: () => ReadonlyArray<PresetEnvironment>;
}) {
  const { scratchEnvironmentId, scratchWorkspaceRootFor, openScratchProject } = input.scratch;

  const warn = (title: string | Msg, description: string | Msg) =>
    void getMessages().then((m) =>
      toastManager.add(
        stackedThreadToast({ type: "warning", title: m(title), description: m(description) }),
      ),
    );

  const resolveTarget = async (
    preset: NewThreadPreset,
    { activeDraftThread, activeThread, defaultProjectRef, handleNewThread }: NewThreadContext,
  ): Promise<{ projectRef: ScopedProjectRef; scratch: boolean } | null> => {
    const environments = input.environments();
    const currentProjectRef = resolveThreadActionProjectRef({
      activeDraftThread,
      activeThread: activeThread ?? undefined,
      defaultProjectRef,
      handleNewThread,
    });
    const currentProject = currentProjectRef ? readProject(currentProjectRef) : null;
    const start = resolveNewThreadPresetStart({
      preset,
      currentProjectRef,
      currentProject,
      currentProjectIsScratch:
        currentProject !== null &&
        isScratchProject(currentProject, scratchWorkspaceRootFor(currentProject.environmentId)),
      currentEnvironmentId:
        activeThread?.environmentId ??
        activeDraftThread?.environmentId ??
        input.homeEnvironmentId(),
      defaultProjectRef,
      projects: readProjects(),
      isConnected: (environmentId) =>
        environments.find((environment) => environment.environmentId === environmentId)?.connection
          .phase === "connected",
    });
    if (start === null) return null;
    switch (start.kind) {
      case "project":
        return { projectRef: start.projectRef, scratch: false };
      case "project-unavailable":
        warn(
          msg`${{ preset: preset.name }}: project unavailable`,
          msg(
            "Its project was removed. Save the preset again from a draft in the project you want.",
          ),
        );
        return null;
      case "machine-unavailable": {
        const label = environments.find(
          (environment) => environment.environmentId === start.environmentId,
        )?.label;
        warn(
          msg`${{ preset: preset.name }}: machine unavailable`,
          label
            ? msg`${{ machine: label }} is not connected, so the preset did not start.`
            : msg("Its machine is not connected, so the preset did not start."),
        );
        return null;
      }
      case "scratch": {
        const environmentId = scratchEnvironmentId(start.environmentId);
        if (environmentId === null) {
          warn(
            msg`${{ preset: preset.name }}: machine unavailable`,
            msg("Its machine is not connected or cannot start threads without a project."),
          );
          return null;
        }
        const project = await openScratchProject(environmentId);
        return project
          ? { projectRef: scopeProjectRef(project.environmentId, project.id), scratch: true }
          : null;
      }
    }
  };

  return async (
    preset: NewThreadPreset,
    options?: { readonly group?: ThreadGroup },
  ): Promise<void> => {
    const context = input.context();
    const target = await resolveTarget(preset, context);
    if (!target) return;
    const { projectRef } = target;
    const opened = await context.handleNewThread(
      projectRef,
      // A thread without a project has no workspace to configure.
      preset.project === "none" || target.scratch
        ? options?.group
          ? { group: options.group }
          : {}
        : {
            ...(preset.envMode !== undefined ? { envMode: preset.envMode } : {}),
            ...(preset.startFromOrigin !== undefined
              ? { startFromOrigin: preset.startFromOrigin }
              : {}),
            ...(options?.group ? { group: options.group } : {}),
          },
    );
    if (!opened) return;

    const provider = appAtomRegistry
      .get(environmentServerConfigsAtom)
      .get(projectRef.environmentId)
      ?.providers.find((entry) => entry.instanceId === preset.modelSelection.instanceId);
    if (!provider?.enabled) {
      warn(
        msg`${{ preset: preset.name }}: model unavailable`,
        msg`This machine has no enabled provider ${{ provider: `"${preset.modelSelection.instanceId}"` }}, so the draft keeps its usual model.`,
      );
      return;
    }
    useComposerDraftStore.getState().setModelSelection(opened.draftId, preset.modelSelection, {
      explicit: true,
      replaceOptions: true,
    });
  };
}

export function useStartNewThreadPreset() {
  const newThread = useHandleNewThread();
  const scratch = useScratchProject();
  const homeEnvironmentId = useAtomValue(newThreadPresetsEnvironmentIdAtom);
  const { environments } = useEnvironments();
  return createStartNewThreadPreset({
    context: () => newThread,
    scratch,
    homeEnvironmentId: () => homeEnvironmentId,
    environments: () => environments,
  });
}
