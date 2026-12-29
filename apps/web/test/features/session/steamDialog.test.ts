import { describe, expect, it } from "bun:test";
import { steamDialogHint } from "../../../src/features/session/steamDialog";

describe("steamDialogHint", () => {
  it("Error - Steam: условная подсказка (Steam переиспользует заголовок для разных ошибок)", () => {
    expect(steamDialogHint("Error - Steam")).toBe(
      "Если Steam пишет, что аккаунт уже играет на другом компьютере, нажмите «Continue» — та игра закроется. Иначе прочитайте окно и ответьте на него.",
    );
  });

  it("любой заголовок с sync/cloud (регистр не важен) — подсказка про синхронизацию", () => {
    expect(steamDialogHint("Steam Cloud Sync Conflict")).toBe(
      "Steam не успел синхронизировать сохранения. Если вы недавно играли на другом устройстве, подождите и повторите. Иначе нажмите «Play anyway».",
    );
    expect(steamDialogHint("CLOUD SAVE CONFLICT")).toBe(
      "Steam не успел синхронизировать сохранения. Если вы недавно играли на другом устройстве, подождите и повторите. Иначе нажмите «Play anyway».",
    );
    expect(steamDialogHint("sync error")).toBe(
      "Steam не успел синхронизировать сохранения. Если вы недавно играли на другом устройстве, подождите и повторите. Иначе нажмите «Play anyway».",
    );
  });

  it("подсказка Steam перед игрой: что нажимать, чтобы игра запустилась", () => {
    expect(steamDialogHint("Подсказка Steam перед игрой")).toBe(
      "Steam показывает подсказку, обычно о геймпаде. Откройте экран и нажимайте кнопку внизу окна («Next», «OK»), пока игра не запустится.",
    );
  });

  it("любой другой заголовок — общая подсказка", () => {
    expect(steamDialogHint("Some Random Dialog")).toBe(
      "Steam что-то спрашивает — откройте экран и ответьте.",
    );
  });
});
