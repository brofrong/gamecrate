import { describe, expect, it } from "bun:test";
import {
  diskLabel,
  formatAgo,
  formatBytes,
  formatClock,
  formatDuration,
  formatUsage,
  installProgressLabel,
  installStageLabel,
  launchStepLabel,
  purposeLabel,
  sessionStageLabel,
} from "../../../src/features/admin/adminFormat";

describe("formatBytes", () => {
  it("1024-основа, одна цифра после запятой от ГБ до 10, дальше — целые", () => {
    expect(formatBytes(317 * 2 ** 20)).toBe("317 МБ");
    expect(formatBytes(2 * 2 ** 30)).toBe("2,0 ГБ");
    expect(formatBytes(7.3 * 2 ** 40)).toBe("7,3 ТБ");
    expect(formatBytes(233 * 2 ** 30)).toBe("233 ГБ");
    expect(formatBytes(512)).toBe("512 Б");
    expect(formatBytes(0)).toBe("0 Б");
  });
});

describe("formatUsage", () => {
  it("занято и всего в единице всего", () => {
    expect(formatUsage(121 * 2 ** 30, 233 * 2 ** 30)).toBe("121 из 233 ГБ");
    expect(formatUsage(1.1 * 2 ** 40, 7.3 * 2 ** 40)).toBe("1,1 из 7,3 ТБ");
  });
});

describe("formatAgo", () => {
  it("секунды, минуты, часы, дни", () => {
    expect(formatAgo(4000)).toBe("4 с назад");
    expect(formatAgo(12 * 60_000)).toBe("12 мин назад");
    expect(formatAgo(3 * 3_600_000)).toBe("3 ч назад");
    expect(formatAgo(2 * 86_400_000)).toBe("2 дн назад");
    expect(formatAgo(-500)).toBe("0 с назад");
  });
});

describe("formatDuration", () => {
  it("минуты, часы с минутами, дни с часами", () => {
    expect(formatDuration(12 * 60_000)).toBe("12 мин");
    expect(formatDuration(65 * 60_000)).toBe("1 ч 5 мин");
    expect(formatDuration(2 * 3_600_000)).toBe("2 ч");
    expect(formatDuration((11 * 24 + 17) * 3_600_000 + 5 * 60_000)).toBe(
      "11 дн 17 ч",
    );
  });
});

describe("diskLabel", () => {
  it("NVMe, HDD и RAID (md127 из Task 1) с дисками-членами", () => {
    expect(
      diskLabel({
        name: "nvme0n1",
        kind: "nvme",
        sizeBytes: 233 * 2 ** 30,
        raidLevel: null,
        members: [],
      }),
    ).toBe("NVMe 233 ГБ");
    expect(
      diskLabel({
        name: "md127",
        kind: "raid",
        sizeBytes: 15625000000 * 512,
        raidLevel: "raid5",
        members: ["sda", "sdb", "sdd"],
      }),
    ).toBe("RAID5 (sda, sdb, sdd) 7,3 ТБ");
    expect(
      diskLabel({
        name: "sdc",
        kind: "hdd",
        sizeBytes: 3.6 * 2 ** 40,
        raidLevel: null,
        members: [],
      }),
    ).toBe("HDD 3,6 ТБ");
  });
});

describe("purposeLabel", () => {
  it("назначения ФС по-русски", () => {
    expect(purposeLabel(["scratch", "steamClient"])).toBe(
      "scratch и шаблон Steam",
    );
    expect(purposeLabel(["library"])).toBe("библиотека игр");
  });
});

describe("sessionStageLabel", () => {
  it("состояние, а при запуске — этап как на экране загрузки", () => {
    expect(sessionStageLabel("playing", "visible")).toBe("играет");
    expect(sessionStageLabel("starting", "steam")).toBe("Запускаем Steam");
    expect(sessionStageLabel("playing", "loading")).toBe("Загружаем игру");
    expect(sessionStageLabel("queued", null)).toBe("Ждём свободный сервер");
    expect(sessionStageLabel("failed", null)).toBe("сбой");
  });

  it("окно Steam добавляется суффиксом, когда заголовок передан", () => {
    expect(sessionStageLabel("starting", "steam", "Error - Steam")).toBe(
      "Запускаем Steam · окно Steam: Error - Steam",
    );
    // Без заголовка (null) или без аргумента — без суффикса.
    expect(sessionStageLabel("starting", "steam", null)).toBe(
      "Запускаем Steam",
    );
    expect(sessionStageLabel("playing", "visible")).toBe("играет");
  });
});

describe("installStageLabel", () => {
  it("queued — «В очереди», иначе этап как на экране загрузки установки", () => {
    expect(installStageLabel("queued", null, 620)).toBe("В очереди");
    expect(installStageLabel("running", "downloading", 620)).toBe(
      "Скачиваем игру",
    );
    expect(installStageLabel("running", "moving", 620)).toBe(
      "Переносим игру в библиотеку",
    );
    expect(installStageLabel("running", null, 620)).toBe("—");
  });

  it("этапы общей библиотеки — подписи админки, а не экрана игрока", () => {
    expect(installStageLabel("running", "space", 620)).toBe(
      "Ждёт место в общей библиотеке",
    );
    expect(installStageLabel("running", "publishing", 620)).toBe(
      "Копирует в общую библиотеку",
    );
  });

  it("вход при установке — в магазин игры", () => {
    expect(installStageLabel("running", "login", 620)).toBe("Входим в Steam");
    expect(installStageLabel("running", "login", 1800000001)).toBe(
      "Входим в Epic Games",
    );
  });
});

describe("installProgressLabel", () => {
  it("процент и объём в единице итога; нет байтов — «—»", () => {
    expect(installProgressLabel(45, 100)).toBe("45 % · 45 из 100 Б");
    expect(installProgressLabel(null, 100)).toBe("—");
    expect(installProgressLabel(45, null)).toBe("—");
  });
});

describe("formatClock", () => {
  it("м:сс до часа, ч:мм:сс от часа, секунды вниз", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(9_999)).toBe("0:09");
    expect(formatClock(220_000)).toBe("3:40");
    expect(formatClock(730_000)).toBe("12:10");
    expect(formatClock(3_725_000)).toBe("1:02:05");
    expect(formatClock(-5)).toBe("0:00");
  });
});

describe("launchStepLabel", () => {
  it("фаза, этап установки или запуска по-русски, неизвестный этап — как есть", () => {
    expect(launchStepLabel("queue", null)).toBe("Очередь");
    expect(launchStepLabel("cloud", null)).toBe("Запуск сервера (облако)");
    expect(launchStepLabel("install", "downloading")).toBe(
      "Установка → Скачиваем игру",
    );
    expect(launchStepLabel("install", "space")).toBe(
      "Установка → Ждёт место в общей библиотеке",
    );
    expect(launchStepLabel("launch", "steam")).toBe(
      "Запуск игры → Запускаем Steam",
    );
    expect(launchStepLabel("install", "login", 620)).toBe(
      "Установка → Входим в Steam",
    );
    expect(launchStepLabel("install", "login", 1800000001)).toBe(
      "Установка → Входим в Epic Games",
    );
    expect(launchStepLabel("launch", "visible")).toBe("Запуск игры → visible");
    expect(launchStepLabel("afterInstall", null)).toBe("После установки");
  });
});
