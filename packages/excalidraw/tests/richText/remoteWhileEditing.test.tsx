import React from "react";

import { FONT_FAMILY, KEYS } from "@excalidraw/common";
import { newElementWith, normalizeTextStyles } from "@excalidraw/element";

import { CaptureUpdateAction } from "@excalidraw/history";

import type { ElementUpdate } from "@excalidraw/element";

import type {
  ExcalidrawTextElement,
  NonDeleted,
  TextStyles,
} from "@excalidraw/element/types";

import { Excalidraw } from "../../index";
import { readDomText } from "../../wysiwyg/surfaces/domOffsets";
import { findTextEditorSurface } from "../../wysiwyg/surfaces/types";
import { setTextEditorMode } from "../../wysiwyg/textEditorMode";
import { API } from "../helpers/api";
import { Keyboard } from "../helpers/ui";
import { act, render, waitFor } from "../test-utils";

import type { RichSurface } from "../../wysiwyg/surfaces/richSurface";
import type { TextEditorSurface } from "../../wysiwyg/surfaces/types";

const { h } = window;

const newText = (text: string, textStyles?: TextStyles) =>
  API.createElement({
    type: "text",
    text,
    fontSize: 20,
    fontFamily: FONT_FAMILY.Excalifont,
    textStyles,
  }) as NonDeleted<ExcalidrawTextElement>;

const getText = (id: string) =>
  h.app.scene.getElement(id) as ExcalidrawTextElement | undefined;

const getSession = () => h.app.text.textEditorSession!;

const openEditor = async (id: string) => {
  API.setSelectedElements([getText(id) as NonDeleted<ExcalidrawTextElement>]);
  Keyboard.keyPress(KEYS.ENTER);
  await waitFor(() => expect(findTextEditorSurface(document)).not.toBe(null));
  const surface = findTextEditorSurface(document)!;
  await waitFor(() => expect(document.activeElement).toBe(surface.el));
  return surface;
};

const select = (surface: TextEditorSurface, start: number, end = start) => {
  act(() => {
    surface.setSelection(start, end, "none");
    getSession().setSelection({ start, end, direction: "none" });
  });
};

/** typing, as each surface gets it (see listEnter.test.tsx) */
const type = (surface: TextEditorSurface, text: string) => {
  if (surface.kind === "rich") {
    for (const char of text) {
      const event = new InputEvent("beforeinput", {
        inputType: "insertText",
        data: char,
        cancelable: true,
        bubbles: true,
      });
      Object.defineProperty(event, "getTargetRanges", { value: () => [] });
      act(() => {
        surface.el.dispatchEvent(event);
      });
    }
    return;
  }
  const { start, end } = surface.getSelection();
  const value = surface.getValue();
  act(() => {
    surface.setValue(`${value.slice(0, start)}${text}${value.slice(end)}`, {
      start: start + text.length,
      end: start + text.length,
      direction: "none",
    });
    surface.el.dispatchEvent(new Event("input"));
  });
};

/** a collaborator's newer version of the element, from the network */
const remoteUpdate = (
  id: string,
  updates: ElementUpdate<ExcalidrawTextElement> | "removed",
) => {
  API.updateScene({
    elements: h.app.scene
      .getElementsIncludingDeleted()
      .filter((element) => updates !== "removed" || element.id !== id)
      .map((element) =>
        element.id === id && updates !== "removed"
          ? newElementWith(element as ExcalidrawTextElement, updates)
          : element,
      ),
    captureUpdate: CaptureUpdateAction.NEVER,
  });
};

/** lets the microtasks and mutation observers the update queued run */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

const submit = (surface: TextEditorSurface) => {
  act(() => {
    Keyboard.exitTextEditor(surface.el as HTMLTextAreaElement);
  });
  expect(findTextEditorSurface(document)).toBe(null);
};

/** the stored styles are canonical and inside the element's text */
const expectCanonical = (element: ExcalidrawTextElement) => {
  const { textStyles, originalText } = element;
  if (textStyles) {
    expect(normalizeTextStyles(textStyles, originalText, textStyles)).toBe(
      textStyles,
    );
    for (const range of textStyles) {
      expect(range.end).toBeLessThanOrEqual(originalText.length);
    }
  }
};

/** the editor shows the session's text, and the rich surface never repaired */
const expectEditorInSync = (surface: TextEditorSurface) => {
  expect(surface.getValue()).toBe(getSession().text);
  if (surface.kind === "rich") {
    expect(readDomText(surface.el)).toBe(getSession().text);
    expect((surface as RichSurface).repairs).toBe(0);
  }
};

describe.each(["textarea", "rich"] as const)(
  "a collaborator's change while a styled text is open (%s)",
  (mode) => {
    beforeEach(async () => {
      setTextEditorMode(mode);
      await render(<Excalidraw handleKeyboardGlobally={true} />);
    });

    afterEach(() => {
      setTextEditorMode("textarea");
    });

    it("applies a change to another element without touching the open editor's text, styles or selection", async () => {
      const edited = newText("hello world", [
        { start: 6, end: 11, bold: true },
      ]);
      const other = newText("other");
      API.updateScene({
        elements: [edited, other],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      const surface = await openEditor(edited.id);
      expect(surface.kind).toBe(mode);
      select(surface, 11);
      type(surface, "!");
      select(surface, 2, 5);
      const stylesBefore = getSession().textStyles;

      remoteUpdate(other.id, {
        originalText: "changed by a collaborator",
        text: "changed by a collaborator",
        textStyles: [{ start: 0, end: 7, italic: true }],
      });
      await settle();

      expect(getText(other.id)!.originalText).toBe("changed by a collaborator");
      expect(findTextEditorSurface(document)).toBe(surface);
      expect(getSession().text).toBe("hello world!");
      expect(getSession().textStyles).toBe(stylesBefore);
      expect(surface.getSelection()).toMatchObject({ start: 2, end: 5 });
      expectEditorInSync(surface);

      submit(surface);
      const result = getText(edited.id)!;
      expect(result.originalText).toBe("hello world!");
      expect(result.textStyles).toEqual([{ start: 6, end: 12, bold: true }]);
      expectCanonical(result);
      expect(getText(other.id)!.textStyles).toEqual([
        { start: 0, end: 7, italic: true },
      ]);
    });

    it("takes a collaborator's newer version into the editor until the user types, and submits it as is", async () => {
      const edited = newText("hello world", [
        { start: 6, end: 11, bold: true },
      ]);
      API.updateScene({
        elements: [edited],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      const surface = await openEditor(edited.id);

      const remoteStyles: TextStyles = [
        { start: 0, end: 3, italic: true },
        { start: 10, end: 15, bold: true },
      ];
      remoteUpdate(edited.id, {
        originalText: "hey hello world",
        text: "hey hello world",
        textStyles: remoteStyles,
      });
      await settle();

      expect(getSession().text).toBe("hey hello world");
      expect(getSession().textStyles).toEqual(remoteStyles);
      expectEditorInSync(surface);

      submit(surface);
      const result = getText(edited.id)!;
      expect(result.originalText).toBe("hey hello world");
      expect(result.textStyles).toEqual(remoteStyles);
      expectCanonical(result);
    });

    it("keeps the user's typed draft over a collaborator's newer version, and submits the draft with its own styles", async () => {
      const edited = newText("hello world", [
        { start: 6, end: 11, bold: true },
      ]);
      API.updateScene({
        elements: [edited],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      const surface = await openEditor(edited.id);
      select(surface, 11);
      type(surface, "!");

      remoteUpdate(edited.id, {
        originalText: "bye",
        text: "bye",
        textStyles: [{ start: 0, end: 3, italic: true }],
      });
      await settle();

      // the editor still shows the draft, and the scene has the remote text
      // until the submit writes the draft back
      expect(getSession().text).toBe("hello world!");
      expect(getSession().textStyles).toEqual([
        { start: 6, end: 12, bold: true },
      ]);
      expect(surface.getSelection()).toMatchObject({ start: 12, end: 12 });
      expectEditorInSync(surface);

      submit(surface);
      const result = getText(edited.id)!;
      expect(result.originalText).toBe("hello world!");
      expect(result.textStyles).toEqual([{ start: 6, end: 12, bold: true }]);
      expectCanonical(result);
    });

    it("re-keys a collaborator's styles onto the draft when the local session never had styles", async () => {
      const edited = newText("hello world");
      API.updateScene({
        elements: [edited],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      const surface = await openEditor(edited.id);
      // typed before the styled range, so passing the styles through as they
      // are would leave them one character early
      select(surface, 0);
      type(surface, "X");

      remoteUpdate(edited.id, {
        originalText: "hello world",
        text: "hello world",
        textStyles: [{ start: 6, end: 11, bold: true }],
      });
      await settle();
      expect(getSession().text).toBe("Xhello world");
      expectEditorInSync(surface);

      submit(surface);
      const result = getText(edited.id)!;
      expect(result.originalText).toBe("Xhello world");
      expect(result.textStyles).toEqual([{ start: 7, end: 12, bold: true }]);
      expectCanonical(result);
    });

    it("leaves an editor the user hasn't typed in alone when another element changes", async () => {
      const edited = newText("hello world", [
        { start: 6, end: 11, bold: true },
      ]);
      const other = newText("other");
      API.updateScene({
        elements: [edited, other],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      const surface = await openEditor(edited.id);
      select(surface, 2, 5);
      const stylesBefore = getSession().textStyles;

      remoteUpdate(other.id, {
        originalText: "changed by a collaborator",
        text: "changed by a collaborator",
      });
      await settle();

      expect(getSession().text).toBe("hello world");
      expect(getSession().textStyles).toBe(stylesBefore);
      expect(surface.getSelection()).toMatchObject({ start: 2, end: 5 });
      expectEditorInSync(surface);
    });

    it("keeps a typed draft through a window blur when a collaborator changed the text meanwhile", async () => {
      const edited = newText("hello world", [
        { start: 6, end: 11, bold: true },
      ]);
      const other = newText("other");
      API.updateScene({
        elements: [edited, other],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      const surface = await openEditor(edited.id);
      select(surface, 11);
      type(surface, "!");

      remoteUpdate(edited.id, {
        originalText: "bye",
        text: "bye",
        textStyles: [{ start: 0, end: 3, italic: true }],
      });
      await settle();
      // the window goes away while the editor keeps the focus
      act(() => {
        surface.el.dispatchEvent(new FocusEvent("blur"));
      });
      expect(document.activeElement).toBe(surface.el);
      // any later update would take the scene's text if the draft were given
      // back to it
      remoteUpdate(other.id, { originalText: "later", text: "later" });
      await settle();

      expect(getSession().text).toBe("hello world!");
      expectEditorInSync(surface);
      submit(surface);
      const result = getText(edited.id)!;
      expect(result.originalText).toBe("hello world!");
      expect(result.textStyles).toEqual([{ start: 6, end: 12, bold: true }]);
      expectCanonical(result);
    });

    it("takes a collaborator's change after a window blur when the scene already has the draft", async () => {
      const edited = newText("hello world", [
        { start: 6, end: 11, bold: true },
      ]);
      API.updateScene({
        elements: [edited],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      const surface = await openEditor(edited.id);
      select(surface, 11);
      type(surface, "!");
      expect(getText(edited.id)!.originalText).toBe("hello world!");

      act(() => {
        surface.el.dispatchEvent(new FocusEvent("blur"));
      });
      remoteUpdate(edited.id, {
        originalText: "bye",
        text: "bye",
        textStyles: [{ start: 0, end: 3, italic: true }],
      });
      await settle();

      // nothing typed is lost: the scene had the draft before the change
      expect(getSession().text).toBe("bye");
      expect(getSession().textStyles).toEqual([
        { start: 0, end: 3, italic: true },
      ]);
      expectEditorInSync(surface);
      submit(surface);
      expect(getText(edited.id)!.originalText).toBe("bye");
    });

    it("closes the editor without bringing the text back when a collaborator deletes it", async () => {
      const edited = newText("hello world", [
        { start: 6, end: 11, bold: true },
      ]);
      API.updateScene({
        elements: [edited],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      const surface = await openEditor(edited.id);
      select(surface, 11);
      type(surface, "!");
      expectEditorInSync(surface);

      remoteUpdate(edited.id, { isDeleted: true });
      await settle();

      expect(findTextEditorSurface(document)).toBe(null);
      expect(h.state.editingTextElement).toBe(null);
      if (mode === "rich") {
        expect((surface as RichSurface).repairs).toBe(0);
      }
      const result = getText(edited.id)!;
      expect(result.isDeleted).toBe(true);
      expectCanonical(result);
      expect(h.elements.filter((element) => !element.isDeleted)).toEqual([]);
    });

    it("closes the editor without recreating the text when a collaborator's scene no longer has it", async () => {
      const edited = newText("hello world", [
        { start: 6, end: 11, bold: true },
      ]);
      const other = newText("other");
      API.updateScene({
        elements: [edited, other],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      const surface = await openEditor(edited.id);
      select(surface, 11);
      type(surface, "!");

      remoteUpdate(edited.id, "removed");
      await settle();

      expect(findTextEditorSurface(document)).toBe(null);
      expect(h.state.editingTextElement).toBe(null);
      if (mode === "rich") {
        expect((surface as RichSurface).repairs).toBe(0);
      }
      expect(getText(edited.id)).toBeFalsy();
      expect(h.elements.map((element) => element.id)).toEqual([other.id]);
    });
  },
);
