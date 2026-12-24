import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";

import {
  COMPOSER_MENTION_DRAG_TYPE,
  COMPOSER_THREAD_CONTEXT_DRAG_TYPE,
  type ComposerMentionDropHost,
  encodeThreadContextDragPayload,
  makeComposerMentionDragHandlers,
} from "./composerMentionDrag.ts";

const makeDragEvent = (options?: {
  mention?: string;
  types?: ReadonlyArray<string>;
  format?: string;
}) => {
  const mention = options?.mention ?? "[index.md](docs/index.md)";
  const format = options?.format ?? COMPOSER_MENTION_DRAG_TYPE;
  const calls: Array<string> = [];
  const event = {
    dataTransfer: {
      types: options?.types ?? [format, "text/plain"],
      getData: (requested: string) => (requested === format ? mention : ""),
      dropEffect: "none",
    },
    nativeEvent: {
      stopPropagation: () => void calls.push("nativeStopPropagation"),
    },
    preventDefault: () => void calls.push("preventDefault"),
    stopPropagation: () => void calls.push("stopPropagation"),
  };
  return { event, calls };
};

const makeHost = (insertResult = true) => {
  const log: Array<string> = [];
  const host: ComposerMentionDropHost = {
    insertMentionAtEnd: (text) => {
      log.push(`insert:${text}`);
      return insertResult;
    },
    insertPullRequestAtEnd: (pullRequest) => {
      log.push(`pr:${pullRequest.number}`);
      return insertResult;
    },
    insertThreadContexts: (refs) => {
      log.push(`threads:${refs.map((ref) => `${ref.environmentId}:${ref.threadId}`).join(",")}`);
    },
    setDragActive: (active) => void log.push(`active:${active}`),
    onInsertRejected: () => void log.push("rejected"),
  };
  return { host, log };
};

describe("makeComposerMentionDragHandlers", () => {
  it("leaves drags without the mention payload alone", () => {
    const { host, log } = makeHost();
    const handlers = makeComposerMentionDragHandlers(host);
    const { event, calls } = makeDragEvent({ types: ["Files"] });
    handlers.onDragEnter(event);
    handlers.onDragOver(event);
    handlers.onDrop(event);
    expect(calls).toEqual([]);
    expect(log).toEqual([]);
  });

  it("claims and delivers dragged thread context references across windows", () => {
    const { host, log } = makeHost();
    const handlers = makeComposerMentionDragHandlers(host);
    const payload = encodeThreadContextDragPayload([
      {
        environmentId: EnvironmentId.make("env-1"),
        threadId: ThreadId.make("thread-42"),
        title: "Gridfinity print",
      },
    ]);
    const { event, calls } = makeDragEvent({
      format: COMPOSER_THREAD_CONTEXT_DRAG_TYPE,
      mention: payload,
      types: [COMPOSER_THREAD_CONTEXT_DRAG_TYPE],
    });
    handlers.onDragEnter(event);
    handlers.onDragOver(event);
    handlers.onDrop(event);
    expect(event.dataTransfer.dropEffect).toBe("move");
    expect(calls).toContain("preventDefault");
    expect(log).toEqual(["active:true", "active:true", "active:false", "threads:env-1:thread-42"]);
  });
});
