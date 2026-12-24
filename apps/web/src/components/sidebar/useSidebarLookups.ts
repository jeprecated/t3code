import { useAtomValue } from "@effect/atom-react";
import {
  projectDisplayNamesByKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { useClientSettings } from "../../hooks/useSettings";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { deriveProviderEntriesByEnvironment } from "../../providerInstances";
import { useProjects, useServerConfigEnvironmentIds } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { environmentPresentations } from "../../state/presentation";
import { projectIconFallbacksByKeyAtom } from "../../state/projects";
import type { SidebarProviderEntry } from "./SidebarThreadRow";

function sameSidebarProviderEntries(
  left: ReadonlyMap<string, SidebarProviderEntry>,
  right: ReadonlyMap<string, SidebarProviderEntry>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [instanceId, entry] of right) {
    const other = left.get(instanceId);
    if (
      other === undefined ||
      other.driverKind !== entry.driverKind ||
      other.enabled !== entry.enabled ||
      other.displayName !== entry.displayName ||
      other.accentColor !== entry.accentColor ||
      other.acpRegistryAgentId !== entry.acpRegistryAgentId ||
      other.acpRegistryIconUrl !== entry.acpRegistryIconUrl ||
      other.models !== entry.models
    ) {
      return false;
    }
  }
  return true;
}

// Resolve providers per environment because default instance ids collide across environments.
export const sidebarProviderEntriesAtom = Atom.make((get) => {
  const providersByEnvironment = get(environmentPresentations.providersByEnvironmentAtom);
  const derived = deriveProviderEntriesByEnvironment(
    [...get(environmentPresentations.serverConfigsAtom)].map(
      ([environmentId, config]) =>
        [environmentId, providersByEnvironment.get(environmentId) ?? [], config.settings] as const,
    ),
  );
  const previous = Option.getOrNull(
    get.self<ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>>(),
  );
  const next = new Map<string, ReadonlyMap<string, SidebarProviderEntry>>();
  let changed = previous === null || previous.size !== derived.size;
  for (const [environmentId, entries] of derived) {
    const prior = previous?.get(environmentId);
    if (prior !== undefined && sameSidebarProviderEntries(prior, entries)) {
      next.set(environmentId, prior);
    } else {
      next.set(environmentId, entries);
      changed = true;
    }
  }
  return !changed && previous !== null ? previous : next;
}).pipe(Atom.withLabel("sidebar-provider-entries"));

export const NO_EXCLUDED_ENVIRONMENTS: ReadonlySet<EnvironmentId> = new Set();

// Build maps in a hook so the compiler can prove they are frozen and cache them.
export function useSidebarLookups(excludedEnvironmentIds: ReadonlySet<EnvironmentId>) {
  const projects = useProjects();
  const environments = useEnvironmentIdentities();
  const allServerConfigs = useServerConfigEnvironmentIds();
  const serverConfigs =
    excludedEnvironmentIds.size === 0
      ? allServerConfigs
      : new Set([...allServerConfigs].filter((id) => !excludedEnvironmentIds.has(id)));
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const projectGroups = useSidebarProjectGroups(excludedEnvironmentIds);
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const projectIconFallbacksByKey = useAtomValue(projectIconFallbacksByKeyAtom(groupingSettings));
  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );
  const projectDisplayNameByKey = projectDisplayNamesByKey(
    projects,
    projectGroups.map((group) => ({
      key: group.projectKey,
      label: group.displayName,
      memberProjectRefs: group.memberProjectRefs,
    })),
  );
  return {
    environments,
    projects,
    serverConfigs,
    projectGroups,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    projectDisplayNameByKey,
    projectIconFallbacksByKey,
  };
}
