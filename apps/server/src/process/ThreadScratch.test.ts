import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ThreadScratch from "./ThreadScratch.ts";

// Cleanup deletes whatever this lists.
it.effect.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "lists only the folders this server made for the thread they name",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const hostTmp = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-scratch-" });
      const server = (state: string) =>
        ThreadScratch.layer.pipe(
          Layer.provide(ServerConfig.layerTest(hostTmp, path.join(hostTmp, state))),
          Layer.provide(Layer.succeed(HostProcess.Environment, { TMPDIR: hostTmp })),
        );
      const thread = ThreadId.make("thread");
      const other = ThreadId.make("other");
      const ensure = (threadId: ThreadId) =>
        ThreadScratch.ThreadScratch.pipe(Effect.flatMap((scratch) => scratch.ensure(threadId)));

      const second = yield* ensure(thread).pipe(Effect.provide(server("second")));
      yield* Effect.gen(function* () {
        const scratch = yield* ThreadScratch.ThreadScratch;
        const directory = yield* scratch.ensure(thread);
        const relabeled = yield* scratch.ensure(other);
        yield* fileSystem.writeFileString(path.join(relabeled!, ".t3-thread"), thread);
        yield* fileSystem.makeDirectory(path.join(path.dirname(directory!), "unmarked"));

        expect(directory).not.toBe(second);
        expect(yield* scratch.list).toEqual([{ threadId: thread, directory }]);
      }).pipe(Effect.provide(server("first")));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
