// Заглушки `moduleStubs.ts` несут ровно те имена, что экспортируют настоящие модули:
// новый экспорт без заглушки уронил бы `--randomize` (см. комментарий там).
// Имена — из исходника: тест не грузит настоящие модули (атомы фич строят клиент `Api`).
import { describe, expect, it } from "bun:test";
import { fileURLToPath } from "node:url";
import { authStub, rpcModules } from "./moduleStubs";

const exportedNames = async (path: string) =>
  [
    ...(await Bun.file(new URL(path, import.meta.url)).text()).matchAll(
      /^export (?:const|class|function) (\w+)/gm,
    ),
  ]
    .map(([, name]) => name ?? "")
    .sort();

describe("module stubs", () => {
  it("rpcStubs have every export of src/features/*/rpc.ts", async () => {
    const features = fileURLToPath(
      new URL("../src/features/", import.meta.url),
    );
    const files = [...new Bun.Glob("*/rpc.ts").scanSync(features)].map(
      (file) => `../src/features/${file}`,
    );
    expect(rpcModules.map(({ file }) => file).sort()).toEqual(files.sort());
    for (const { file, stub } of rpcModules) {
      expect(Object.keys(stub()).sort()).toEqual(await exportedNames(file));
    }
  });

  it("authStub has every export of src/features/auth/client.ts", async () => {
    expect(Object.keys(authStub()).sort()).toEqual(
      await exportedNames("../src/features/auth/client.ts"),
    );
  });
});
