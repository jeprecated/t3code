import { describe, expect, it } from "vite-plus/test";

import { buildPrContentPrompt, buildThreadTitlePrompt } from "./textGenerationPrompts.ts";
import { normalizeCliError } from "./textGenerationUtils.ts";

describe("normalizeCliError", () => {
  it("does not expose CLI failure details in the public error message", () => {
    const result = normalizeCliError(
      "codex",
      "generateCommitMessage",
      new Error("request failed with access_token=secret-token"),
      "Failed to generate a commit message",
    );

    expect(result.detail).toBe("Failed to generate a commit message");
    expect(result.message).not.toContain("secret-token");
  });
});

describe("buildPrContentPrompt", () => {
  const change = {
    baseBranch: "main",
    headBranch: "feature/subtract",
    commitSummary: "Add subtract helper",
    diffSummary: "math.ts | 4 ++++",
    diffPatch: "+export function subtract(a: number, b: number) {",
  };
  const requiredHeadings =
    "body must be markdown and include headings '## Summary' and '## Testing'";

  it("lets custom instructions replace the default body format", () => {
    const { prompt } = buildPrContentPrompt({
      ...change,
      policy: {
        kind: "custom",
        inferRepositoryConventions: false,
        changeRequestInstructions:
          "Always leave the PR/MR description completely empty. Do not include headings, summaries, testing notes, or attribution.",
      },
    });
    expect(prompt).toContain("Always leave the PR/MR description completely empty.");
    expect(prompt).not.toContain(requiredHeadings);
  });
});

describe("buildThreadTitlePrompt", () => {
  it("omits grouping schema and instructions when grouping is absent or regenerating", () => {
    const plain = buildThreadTitlePrompt({
      message: "Fix checkout retry",
      projectTitle: "Store",
    });
    expect(plain.prompt).not.toContain("Existing thread groups:");
    expect(Object.keys(plain.outputSchema.fields)).toEqual(["title", "needsRefinement"]);

    const regen = buildThreadTitlePrompt({
      message: "Fix checkout retry",
      projectTitle: "Store",
      previousTitle: "Old title",
      grouping: {
        instructions: "Put store work in Commerce",
        existingGroups: ["Commerce"],
      },
    });
    expect(regen.prompt).not.toContain("Existing thread groups:");
    expect(Object.keys(regen.outputSchema.fields)).toEqual(["title", "needsRefinement"]);
  });

  it("includes existing groups, metadata, and nullable group output when grouping is configured", () => {
    const { prompt, outputSchema } = buildThreadTitlePrompt({
      message: "Update brick catalog sync",
      projectTitle: "lego-sync",
      grouping: {
        instructions: "Group lego repos on quartz into LEGO Work.",
        existingGroups: ["LEGO Work", "Ops"],
        environmentName: "quartz",
        workspacePath: "/work/lego-sync",
      },
    });
    expect(prompt).toContain("Existing thread groups:\n- LEGO Work\n- Ops");
    expect(prompt).toContain("- Host: quartz");
    expect(prompt).toContain("- Project: lego-sync");
    expect(prompt).toContain("- Workspace path: /work/lego-sync");
    expect(prompt).toContain("Group lego repos on quartz into LEGO Work.");
    expect(Object.keys(outputSchema.fields)).toEqual(["title", "needsRefinement", "group"]);
  });
});
