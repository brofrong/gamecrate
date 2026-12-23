// Точка входа образа cg-app. Роль грузится через `import()`: у каждой свой конфиг из окружения,
// и модули чужих ролей в процессе не выполняются.
import { parseCommand, usage } from "./command";
import { healthUrl, isHealthy } from "./healthcheck";

const command = parseCommand(process.argv.slice(2));

switch (command?.kind) {
  case "api":
    await import("@cg/api/main");
    break;
  case "orchestrator":
    await import("@cg/orchestrator/main");
    break;
  case "agent":
    await import("@cg/agent/main");
    break;
  case "own-games":
    (await import("@cg/api/own-games-cli")).runCli(command.args);
    break;
  case "prefix-template":
    (await import("@cg/agent/prefix-template-cli")).runCli(command.args);
    break;
  case "healthcheck":
    process.exit(
      (await isHealthy(healthUrl(command.service, process.env))) ? 0 : 1,
    );
  case undefined:
    console.error(usage);
    process.exit(2);
}
