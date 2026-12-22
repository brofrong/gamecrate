/** Что запускает исполняемый файл `cg-app`: роль сервера, разовую команду или healthcheck. */
export type Command =
  | { readonly kind: "api" | "orchestrator" | "agent" }
  | {
      readonly kind: "own-games" | "prefix-template";
      readonly args: readonly string[];
    }
  | { readonly kind: "healthcheck"; readonly service: HealthService };

export type HealthService = "api" | "orchestrator";

export const usage = `использование: cg-app <команда>
  api | orchestrator | agent           процесс сервера
  healthcheck <api|orchestrator>       GET /healthz в этом контейнере: код 0 или 1
  own-games add-version …              версия игры «Из ящика» из архива в stdin
  prefix-template <appId>…             собрать шаблоны префикса Proton`;

const healthProbe = (port: string) =>
  `fetch('http://localhost:'+(${port})+'/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))`;

/**
 * `bun` в образе — ссылка на этот же файл: compose-файлы обновляются на серверах отдельно от
 * образа, и прежние строки `command` и healthcheck должны работать дословно. Другой код `bun`
 * из образа не запустит.
 */
const bunScripts: Readonly<Record<string, string>> = {
  "apps/api/src/main.ts": "api",
  "apps/orchestrator/src/main.ts": "orchestrator",
  "apps/agent/src/main.ts": "agent",
  "apps/api/src/ownGames/cli.ts": "own-games",
  "apps/agent/src/prefixTemplateCli.ts": "prefix-template",
};

const bunProbes: Readonly<Record<string, HealthService>> = {
  [healthProbe("process.env.PORT||3000")]: "api",
  [healthProbe("process.env.ORCHESTRATOR_PORT||3001")]: "orchestrator",
};

const own = <V>(record: Readonly<Record<string, V>>, key: string) =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/** `undefined` — такой команды нет. */
export const parseCommand = (argv: readonly string[]): Command | undefined => {
  const [first = "", ...args] = argv;
  if (first === "-e") {
    const service = own(bunProbes, args[0] ?? "");
    return service === undefined || args.length !== 1
      ? undefined
      : { kind: "healthcheck", service };
  }
  const name = own(bunScripts, first) ?? first;
  switch (name) {
    case "api":
    case "orchestrator":
    case "agent":
      return args.length === 0 ? { kind: name } : undefined;
    case "own-games":
    case "prefix-template":
      return { kind: name, args };
    case "healthcheck": {
      const [service] = args;
      return args.length === 1 &&
        (service === "api" || service === "orchestrator")
        ? { kind: name, service }
        : undefined;
    }
    default:
      return undefined;
  }
};
