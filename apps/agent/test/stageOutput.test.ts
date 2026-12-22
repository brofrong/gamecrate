import { describe, expect, it } from "bun:test";
import {
  initialDialogState,
  nextDialog,
  parseStageOutput,
} from "../src/stageOutput";

describe("parseStageOutput", () => {
  it("parses a stage line with no dialog", () => {
    expect(parseStageOutput("login\n")).toEqual({
      stage: "login",
      dialog: null,
    });
  });

  it("parses a dialog line after the stage", () => {
    expect(parseStageOutput("login\ndialog Error - Steam\n")).toEqual({
      stage: "login",
      dialog: "Error - Steam",
    });
  });

  it("ignores \\r from CRLF line endings", () => {
    expect(parseStageOutput("prepare\r\ndialog Steam Cloud\r\n")).toEqual({
      stage: "prepare",
      dialog: "Steam Cloud",
    });
  });

  it("treats an empty remainder after `dialog ` as no window", () => {
    expect(parseStageOutput("login\ndialog \n")).toEqual({
      stage: "login",
      dialog: null,
    });
  });

  it("parses a single line with no trailing newline", () => {
    expect(parseStageOutput("visible")).toEqual({
      stage: "visible",
      dialog: null,
    });
  });
});

/** Состояние после опросов с такими ответами подряд. */
const after = (...observed: ReadonlyArray<string | null>) =>
  observed.reduce(nextDialog, initialDialogState);

describe("nextDialog", () => {
  it("two polls of a new title do not change current", () => {
    expect(after("A").current).toBeNull();
    expect(after("A", "A").current).toBeNull();
  });

  it("three polls in a row of the same title set current", () => {
    expect(after("A", "A", "A").current).toBe("A");
  });

  it("a different title before the third poll starts the count again", () => {
    expect(after("A", "A", "B").current).toBeNull();
    expect(after("A", "A", "B", "B").current).toBeNull();
    expect(after("A", "A", "B", "B", "B").current).toBe("B");
  });

  it("two null polls after a set title keep current", () => {
    expect(after("A", "A", "A", null, null).current).toBe("A");
  });

  it("three null polls in a row after a set title clear current", () => {
    expect(after("A", "A", "A", null, null, null).current).toBeNull();
  });
});
