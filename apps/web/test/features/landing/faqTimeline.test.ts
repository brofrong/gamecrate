import { describe, expect, it } from "bun:test";
import {
  chatFrame,
  chatTime,
  progressOf,
} from "../../../src/features/landing/faqTimeline";

const questions = ["Раз?", "А два?", "И три?"];
const at = (progress: number) =>
  chatFrame(chatTime(progress, questions.length), questions);

describe("переписка FAQ", () => {
  it("начинается с отвеченного вопроса и кончается отвеченными всеми", () => {
    expect(at(0)).toMatchObject({ sent: 1, answered: 1, draft: "" });
    expect(at(1)).toMatchObject({
      index: 2,
      sent: 3,
      answered: 3,
      typing: false,
      draft: "",
    });
  });

  it("вопрос набирается, отправляется, потом приходит ответ", () => {
    expect(chatFrame(1.1, questions)).toMatchObject({ sent: 1, answered: 1 });
    expect("А два?").toStartWith(chatFrame(1.1, questions).draft);
    expect(chatFrame(1.1, questions).draft).not.toBe("");
    expect(chatFrame(1.3, questions).draft).toBe("А два?");
    expect(chatFrame(1.45, questions)).toMatchObject({
      sent: 2,
      answered: 1,
      typing: true,
      draft: "",
    });
    expect(chatFrame(1.6, questions)).toMatchObject({ answered: 2 });
  });

  it("сообщения только прибавляются", () => {
    let last = 0;
    for (let i = 0; i <= 200; i++) {
      const { sent, answered } = at(i / 200);
      expect(sent + answered).toBeGreaterThanOrEqual(last);
      expect(sent - answered).toBeWithin(0, 2);
      last = sent + answered;
    }
  });

  it("переход к вопросу показывает его ответ", () => {
    questions.forEach((_, i) => {
      const frame = at(progressOf(i, questions.length));
      expect(frame.index).toBe(i);
      expect(frame.answered).toBe(i + 1);
    });
  });
});
