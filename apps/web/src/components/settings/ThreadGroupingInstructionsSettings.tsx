import { useGT } from "gt-react";
import { useRef } from "react";

import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingResetButton } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function ThreadGroupingInstructionsSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const { targets } = useSettingsScope();
  const scopeKey = targets.map((target) => `${target.environmentId}:${target.projectId}`).join(",");
  const edited = useRef(false);
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["threadGroupingInstructions"]);

  return (
    <SettingsRow
      serverScoped
      settingKeys={["threadGroupingInstructions"]}
      {...searchableSetting("thread-grouping-instructions")}
      description={gt`Automatically places new ungrouped threads into an existing thread group during initial title generation.`}
      resetAction={
        mixed || settings.threadGroupingInstructions !== "" ? (
          <SettingResetButton
            ariaLabel={gt`Reset thread grouping instructions to default`}
            onClick={() => updateSettings({ threadGroupingInstructions: "" })}
          />
        ) : null
      }
    >
      <div className="mt-3 max-w-2xl pb-3.5">
        <Textarea
          key={`${scopeKey}:${mixed}:${settings.threadGroupingInstructions}`}
          dir="auto"
          aria-label={gt`Thread grouping instructions`}
          onChange={() => {
            edited.current = true;
          }}
          rows={4}
          defaultValue={mixed ? "" : settings.threadGroupingInstructions}
          placeholder={
            mixed
              ? gt`Mixed. Enter instructions to apply to all selected targets.`
              : gt`Group deploy and infra threads into "Ops". Leave one-off questions ungrouped.`
          }
          onBlur={(event) => {
            const value = event.target.value.trim();
            if (edited.current && (mixed || value !== settings.threadGroupingInstructions))
              updateSettings({ threadGroupingInstructions: value });
            edited.current = false;
          }}
        />
      </div>
    </SettingsRow>
  );
}
