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

describe("nextDialog", () => {
  it("one poll of a new title does not change current", () => {
    const state = nextDialog(initialDialogState, "A");
    expect(state.current).toBeNull();
  });

  it("two polls in a row of the same title set current", () => {
    const state = nextDialog(nextDialog(initialDialogState, "A"), "A");
    expect(state.current).toBe("A");
  });

  it("a different title before the second poll keeps current unset", () => {
    const state = nextDialog(nextDialog(initialDialogState, "A"), "B");
    expect(state.current).toBeNull();
  });

  it("one null poll after a set title keeps current", () => {
    const set = nextDialog(nextDialog(initialDialogState, "A"), "A");
    const state = nextDialog(set, null);
    expect(state.current).toBe("A");
  });

  it("two null polls in a row after a set title clear current", () => {
    const set = nextDialog(nextDialog(initialDialogState, "A"), "A");
    const state = nextDialog(nextDialog(set, null), null);
    expect(state.current).toBeNull();
  });
});
