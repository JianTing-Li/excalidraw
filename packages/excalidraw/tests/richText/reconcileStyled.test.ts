import { FONT_FAMILY } from "@excalidraw/common";
import {
  applyTextEdit,
  newElementWith,
  normalizeTextStyles,
  setRangeStyle,
  syncInvalidIndices,
} from "@excalidraw/element";

import type {
  ExcalidrawTextElement,
  NonDeletedExcalidrawElement,
  OrderedExcalidrawElement,
  TextStyles,
} from "@excalidraw/element/types";

import { getDefaultAppState } from "../../appState";
import { reconcileElements } from "../../data/reconcile";
import { API } from "../helpers/api";

import type { RemoteExcalidrawElement } from "../../data/reconcile";
import type { AppState } from "../../types";

type Text = ExcalidrawTextElement & OrderedExcalidrawElement;

const BASE_TEXT = "hello world";
const BASE_STYLES: TextStyles = [{ start: 6, end: 11, bold: true }];

const appState = (overrides: Partial<AppState> = {}) =>
  ({ ...getDefaultAppState(), ...overrides } as AppState);

/** the version both clients start from, as both scenes hold it */
const createBase = () => {
  const element = API.createElement({
    type: "text",
    text: BASE_TEXT,
    fontSize: 20,
    fontFamily: FONT_FAMILY.Excalifont,
    textStyles: BASE_STYLES,
  }) as ExcalidrawTextElement;
  return syncInvalidIndices([element])[0] as Text;
};

/** client A types "big " before "world": the text changes, the bold shifts */
const editText = (base: Text, versionNonce: number) => {
  const nextText = "hello big world";
  const textStyles = applyTextEdit(
    base.textStyles,
    base.originalText,
    nextText,
    { start: 6, end: 6, insert: "big " },
    {},
  );
  return newElementWith(base, {
    originalText: nextText,
    text: nextText,
    textStyles,
    versionNonce,
  });
};

/** client B italicizes "hello": only the styles change */
const editStyles = (base: Text, versionNonce: number) =>
  newElementWith(base, {
    textStyles: setRangeStyle(base.textStyles, base.originalText, 0, 5, {
      italic: true,
    }),
    versionNonce,
  });

const reconcile = (local: Text, remote: Text, state = appState()) =>
  reconcileElements(
    [local],
    [remote as unknown as RemoteExcalidrawElement],
    state,
  ) as unknown as Text[];

/** what makes a text element's content: one version's text and styles */
const contentOf = (element: ExcalidrawTextElement) => ({
  version: element.version,
  versionNonce: element.versionNonce,
  originalText: element.originalText,
  text: element.text,
  textStyles: element.textStyles,
});

const expectCanonical = (element: ExcalidrawTextElement) => {
  const styles = element.textStyles!;
  // canonical input comes back as the same array (I5)
  expect(normalizeTextStyles(styles, element.originalText, styles)).toBe(
    styles,
  );
  for (const range of styles) {
    expect(range.start).toBeGreaterThanOrEqual(0);
    expect(range.start).toBeLessThan(range.end);
    expect(range.end).toBeLessThanOrEqual(element.originalText.length);
  }
};

describe("reconciling concurrent edits of a styled text", () => {
  it("takes a newer text edit whole over an older style edit, never mixing text from one with styles from the other", () => {
    const base = createBase();
    const styled = editStyles(base, 500);
    const textEdit = newElementWith(editText(base, 500), {}, true);
    expect(textEdit.version).toBe(styled.version + 1);

    // on the style editor's client the text edit comes in and wins
    const [onB] = reconcile(styled, textEdit);
    expect(contentOf(onB)).toEqual(contentOf(textEdit));
    expect(onB.textStyles).toEqual([{ start: 10, end: 15, bold: true }]);
    expect(onB.originalText.slice(10, 15)).toBe("world");

    // the text editor's client keeps its own copy whole
    const [onA] = reconcile(textEdit, styled);
    expect(contentOf(onA)).toEqual(contentOf(textEdit));
  });

  it("takes a newer style edit whole over an older text edit, so the styles never land on the other client's text", () => {
    const base = createBase();
    const textEdit = editText(base, 500);
    const styled = newElementWith(editStyles(base, 500), {}, true);
    expect(styled.version).toBe(textEdit.version + 1);

    const [onA] = reconcile(textEdit, styled);
    expect(contentOf(onA)).toEqual(contentOf(styled));
    expect(onA.originalText).toBe(BASE_TEXT);
    expect(onA.textStyles).toEqual([
      { start: 0, end: 5, italic: true },
      { start: 6, end: 11, bold: true },
    ]);
    // the italic covers "hello" on the text it was made for
    expect(onA.originalText.slice(0, 5)).toBe("hello");

    const [onB] = reconcile(styled, textEdit);
    expect(contentOf(onB)).toEqual(contentOf(styled));
  });

  it("breaks a version tie by the lower versionNonce and takes that client's element whole on both clients", () => {
    for (const [textNonce, styleNonce] of [
      [100, 900],
      [900, 100],
    ]) {
      const base = createBase();
      const textEdit = editText(base, textNonce);
      const styled = editStyles(base, styleNonce);
      expect(textEdit.version).toBe(styled.version);

      const winner = textNonce < styleNonce ? textEdit : styled;
      const [onA] = reconcile(textEdit, styled);
      const [onB] = reconcile(styled, textEdit);

      expect(contentOf(onA)).toEqual(contentOf(winner));
      expect(contentOf(onB)).toEqual(contentOf(winner));
    }
  });

  it("keeps the local copy whole on an exact version and versionNonce tie", () => {
    const base = createBase();
    const textEdit = editText(base, 300);
    const styled = editStyles(base, 300);

    const [onA] = reconcile(textEdit, styled);
    expect(onA).toBe(textEdit);
    const [onB] = reconcile(styled, textEdit);
    expect(onB).toBe(styled);
  });

  it("takes a newer remote copy of the text being edited whole, its styles with its text", () => {
    const base = createBase();
    const local = editStyles(base, 500);
    const remote = newElementWith(editText(base, 500), {}, true);

    const [result] = reconcile(
      local,
      remote,
      appState({ editingTextElement: local }),
    );
    expect(result).toBe(remote);
    expect(contentOf(result)).toEqual(contentOf(remote));
  });

  it("keeps the local copy of the text being edited whole when it is newer", () => {
    const base = createBase();
    const local = newElementWith(editStyles(base, 500), {}, true);
    const remote = editText(base, 500);

    const [result] = reconcile(
      local,
      remote,
      appState({ editingTextElement: local }),
    );
    expect(result).toBe(local);
    expect(contentOf(result)).toEqual(contentOf(local));
  });

  it("keeps the local copy of a text being resized whole, even against a newer remote text edit", () => {
    const base = createBase();
    const local = editStyles(base, 500);
    const remote = newElementWith(editText(base, 500), {}, true);

    const [result] = reconcile(
      local,
      remote,
      appState({ resizingElement: local as NonDeletedExcalidrawElement }),
    );
    expect(result).toBe(local);
    expect(contentOf(result)).toEqual(contentOf(local));
  });

  it("leaves the winner's styles canonical and within its originalText, whichever side wins", () => {
    const base = createBase();
    for (const [textNonce, styleNonce, bumpText, bumpStyles] of [
      [100, 900, false, false],
      [900, 100, false, false],
      [500, 500, true, false],
      [500, 500, false, true],
    ] as const) {
      let textEdit = editText(base, textNonce);
      let styled = editStyles(base, styleNonce);
      if (bumpText) {
        textEdit = newElementWith(textEdit, {}, true);
      }
      if (bumpStyles) {
        styled = newElementWith(styled, {}, true);
      }
      for (const [local, remote] of [
        [textEdit, styled],
        [styled, textEdit],
      ]) {
        const [result] = reconcile(local, remote);
        expectCanonical(result);
        expect(
          [contentOf(textEdit), contentOf(styled)].map((c) =>
            JSON.stringify(c),
          ),
        ).toContain(JSON.stringify(contentOf(result)));
      }
    }
  });
});
