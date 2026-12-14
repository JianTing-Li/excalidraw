import React from "react";

import { FONT_FAMILY, KEYS } from "@excalidraw/common";
import { normalizeTextStyles } from "@excalidraw/element";
import { CaptureUpdateAction } from "@excalidraw/history";

import type {
  ExcalidrawTextElement,
  NonDeleted,
  NonDeletedExcalidrawElement,
  TextStyles,
} from "@excalidraw/element/types";

import { serializeAsJSON } from "../../data/json";
import { reconcileElements } from "../../data/reconcile";
import { restoreElements } from "../../data/restore";
import { getDefaultAppState } from "../../appState";
import { Excalidraw } from "../../index";
import { exportScene } from "../../scene/export";
import { readDomText } from "../../wysiwyg/surfaces/domOffsets";
import { findTextEditorSurface } from "../../wysiwyg/surfaces/types";
import { setTextEditorMode } from "../../wysiwyg/textEditorMode";
import { API } from "../helpers/api";
import { Keyboard } from "../helpers/ui";
import { render, waitFor } from "../test-utils";

import type { RemoteExcalidrawElement } from "../../data/reconcile";

const { h } = window;

const createText = (text: string, textStyles?: TextStyles) =>
  API.createElement({
    type: "text",
    text,
    fontSize: 20,
    fontFamily: FONT_FAMILY.Excalifont,
    textStyles,
  }) as NonDeleted<ExcalidrawTextElement>;

/**
 * The element a client predating rich text sends after an edit: it changes
 * the text and bumps the version, and carries `textStyles` along as a key it
 * doesn't know (it spreads and mutates whole elements), untouched.
 */
const editedByOlderClient = (
  element: ExcalidrawTextElement,
  text: string,
): ExcalidrawTextElement => ({
  ...element,
  text,
  originalText: text,
  version: element.version + 1,
  versionNonce: element.versionNonce + 1,
  updated: element.updated + 1,
});

/** received as JSON, the way collaboration and files deliver elements */
const restoreText = (element: ExcalidrawTextElement) =>
  restoreElements(
    JSON.parse(JSON.stringify([element])),
    null,
  )[0] as ExcalidrawTextElement;

/** in bounds of the text, and in the canonical form restore promises (I3) */
const expectSafeStyles = (element: ExcalidrawTextElement) => {
  const { textStyles, originalText } = element;
  expect(textStyles).toBeDefined();
  for (const range of textStyles!) {
    expect(range.start).toBeGreaterThanOrEqual(0);
    expect(range.end).toBeLessThanOrEqual(originalText.length);
    expect(range.start).toBeLessThan(range.end);
  }
  expect(normalizeTextStyles(textStyles!, originalText)).toEqual(textStyles);
};

const exportSvgText = async (element: ExcalidrawTextElement) => {
  const svg = await exportScene({
    type: "svg",
    data: {
      elements: [element as NonDeletedExcalidrawElement],
      appState: { viewBackgroundColor: "#ffffff" },
      files: {},
    },
    config: { canvasBackgroundColor: false },
  });
  return [...svg.querySelectorAll("text")]
    .map((text) => text.textContent)
    .join("\n");
};

describe("styled text edited by a client that predates rich text", () => {
  it("clamps the styles into the shorter text, canonical, and exports it without crashing (they may sit on the wrong characters)", async () => {
    const saved = createText("hello world", [
      { start: 0, end: 5, bold: true },
      { start: 6, end: 11, italic: true, color: "#1971c2" },
    ]);

    const restored = restoreText(editedByOlderClient(saved, "hello wo"));

    expect(restored.originalText).toBe("hello wo");
    expect(restored.textStyles).toEqual([
      { start: 0, end: 5, bold: true },
      { start: 6, end: 8, italic: true, color: "#1971c2" },
    ]);
    expectSafeStyles(restored);
    expect(await exportSvgText(restored)).toBe("hello wo");
  });

  it("drops a range that starts past the shortened text and keeps the others, even on the wrong characters", async () => {
    const saved = createText("hello world", [
      { start: 0, end: 5, bold: true },
      { start: 6, end: 11, underline: true },
    ]);

    // the older client deleted "hello ": the bold was keyed to "hello" and
    // is kept at its offsets, now over "world" (the documented limitation)
    const restored = restoreText(editedByOlderClient(saved, "world"));

    expect(restored.originalText).toBe("world");
    expect(restored.textStyles).toEqual([{ start: 0, end: 5, bold: true }]);
    expectSafeStyles(restored);
    expect(await exportSvgText(restored)).toBe("world");
  });

  it("keeps the styles in bounds and canonical when the text grows, though they then land on the wrong characters", () => {
    const saved = createText("hello world", [
      { start: 6, end: 11, bold: true, link: "https://example.com" },
    ]);

    const restored = restoreText(
      editedByOlderClient(saved, "Hey, hello world"),
    );

    expect(restored.originalText).toBe("Hey, hello world");
    expectSafeStyles(restored);
    // the offsets stay where they were, so the bold link that was on
    // "world" is now on "ello " (the documented limitation)
    expect(restored.textStyles).toEqual([
      { start: 6, end: 11, bold: true, link: "https://example.com" },
    ]);
    expect(restored.originalText.slice(6, 11)).toBe("ello ");
  });

  it("drops the styles when an older client empties the text", () => {
    const saved = createText("hello", [{ start: 0, end: 5, bold: true }]);

    const restored = restoreText(editedByOlderClient(saved, ""));

    expect(restored.originalText).toBe("");
    expect("textStyles" in restored).toBe(false);
  });
});

describe("an older client's edit arriving in a collaboration session", () => {
  afterEach(() => {
    setTextEditorMode("textarea");
  });

  it.each(["textarea", "rich"] as const)(
    "is restored and reconciled into the scene with its styles clamped to its text, and the %s editor opened on it shows that text and those styles",
    async (mode) => {
      setTextEditorMode(mode);
      await render(
        React.createElement(Excalidraw, { handleKeyboardGlobally: true }),
      );
      const local = createText("hello world", [
        { start: 0, end: 5, bold: true },
        { start: 6, end: 11, italic: true },
      ]);
      API.updateScene({
        elements: [local],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      const before = h.app.scene.getElement(local.id) as ExcalidrawTextElement;

      // the restore and reconcile steps of excalidraw-app's
      // Collab._reconcileElements (it also bumps versions after, which
      // changes nothing here: the remote version is higher)
      const existing = h.app.scene.getElementsIncludingDeleted();
      const remote = restoreElements(
        JSON.parse(
          JSON.stringify([editedByOlderClient(before, "hello wo")]),
        ) as RemoteExcalidrawElement[],
        existing,
      ) as RemoteExcalidrawElement[];
      API.updateScene({
        elements: reconcileElements(existing, remote, h.state),
        captureUpdate: CaptureUpdateAction.NEVER,
      });

      const element = h.app.scene.getElement(local.id) as ExcalidrawTextElement;
      expect(element.originalText).toBe("hello wo");
      expect(element.version).toBe(before.version + 1);
      expect(element.textStyles).toEqual([
        { start: 0, end: 5, bold: true },
        { start: 6, end: 8, italic: true },
      ]);
      expectSafeStyles(element);

      API.setSelectedElements([element as NonDeleted<ExcalidrawTextElement>]);
      Keyboard.keyPress(KEYS.ENTER);
      await waitFor(() =>
        expect(findTextEditorSurface(document)).not.toBe(null),
      );
      const surface = findTextEditorSurface(document)!;
      expect(surface.kind).toBe(mode);
      expect(surface.getValue()).toBe("hello wo");
      if (mode === "rich") {
        expect(readDomText(surface.el)).toBe("hello wo");
        // the editor draws the clamped styles, not the ones it was sent
        const spans = [...surface.el.querySelectorAll<HTMLElement>("span")];
        const styledRuns = spans
          .filter(
            (span) =>
              span.style.fontWeight === "bold" ||
              span.style.fontStyle === "italic",
          )
          .map((span) => [
            span.textContent,
            span.style.fontWeight === "bold" ? "bold" : "italic",
          ]);
        expect(styledRuns).toEqual([
          ["hello", "bold"],
          ["wo", "italic"],
        ]);
      }
      const session = h.app.text.textEditorSession!;
      expect(session.text).toBe("hello wo");
      expect(session.textStyles).toEqual(element.textStyles);
    },
  );
});

describe("files and scenes across rich text versions", () => {
  it("round-trips a styled text saved by this version through serialize and restore unchanged", () => {
    const element = createText("hello world", [
      { start: 0, end: 5, bold: true, underline: true },
      { start: 6, end: 11, color: "#1971c2", fontScale: 2 },
    ]);
    const restored = restoreElements([element], null);

    const json = serializeAsJSON(restored, getDefaultAppState(), {}, "local");
    const reloaded = restoreElements(JSON.parse(json).elements, null);

    expect(reloaded).toEqual(restored);
    expect((reloaded[0] as ExcalidrawTextElement).textStyles).toEqual(
      element.textStyles,
    );
  });

  it("restores text from a file predating rich text with no textStyles key added", () => {
    // a text element as a file from before rich text holds it
    const legacy = {
      type: "text",
      version: 3,
      versionNonce: 1234,
      isDeleted: false,
      id: "legacy-text",
      fillStyle: "solid",
      strokeWidth: 2,
      strokeStyle: "solid",
      roughness: 1,
      opacity: 100,
      angle: 0,
      x: 10,
      y: 20,
      strokeColor: "#1e1e1e",
      backgroundColor: "transparent",
      width: 110,
      height: 25,
      seed: 42,
      groupIds: [],
      frameId: null,
      roundness: null,
      boundElements: [],
      updated: 1700000000000,
      link: null,
      locked: false,
      fontSize: 20,
      fontFamily: 1,
      text: "hello world",
      textAlign: "left",
      verticalAlign: "top",
      containerId: null,
      originalText: "hello world",
      lineHeight: 1.25,
    };

    const restored = restoreElements(
      [legacy as unknown as ExcalidrawTextElement],
      null,
    )[0] as ExcalidrawTextElement;
    expect(restored.originalText).toBe("hello world");
    expect(restored.type).toBe("text");
    expect("textStyles" in restored).toBe(false);
    expect(
      serializeAsJSON([restored], getDefaultAppState(), {}, "local"),
    ).not.toContain("textStyles");
  });
});
