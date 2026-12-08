import { act } from "@testing-library/react";
import React from "react";

import { KEYS } from "@excalidraw/common";

import { CommandPalette, Excalidraw } from "../index";

import { API } from "./helpers/api";
import { fireEvent, render, waitFor } from "./test-utils";

import type { LibraryItems } from "../types";

const { h } = window;

const createLibraryItem = (
  id: string,
  name: string,
  type: "rectangle" | "ellipse" | "diamond",
): LibraryItems[number] => ({
  id,
  name,
  status: "unpublished",
  created: 1,
  elements: [API.createElement({ type, id: `${id}-element` })],
});

const getLibraryRows = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>(
      ".command-palette-dialog .command-item",
    ),
  );

const getSelectedRows = () =>
  getLibraryRows().filter((row) => row.classList.contains("item-selected"));

const pressKey = (key: string) => {
  fireEvent.keyDown(window, { key });
};

describe("command palette", () => {
  // https://github.com/excalidraw/excalidraw/issues/12817
  it("keyboard navigation handles library items with the same name", async () => {
    const libraryItems: LibraryItems = [
      createLibraryItem("twin-1", "Twin Widget", "rectangle"),
      createLibraryItem("twin-2", "Twin Widget", "ellipse"),
      createLibraryItem("twin-3", "Twin Widget Extra", "diamond"),
    ];

    await render(
      <Excalidraw initialData={{ libraryItems }}>
        <CommandPalette />
      </Excalidraw>,
    );

    act(() => {
      h.app.setState({ openDialog: { name: "commandPalette" } });
    });

    const input = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>(
        ".command-palette-dialog input",
      );
      expect(el).not.toBeNull();
      return el!;
    });

    fireEvent.change(input, { target: { value: "Twin Widget" } });

    await waitFor(() => expect(getLibraryRows()).toHaveLength(3));

    // exactly one row is highlighted at a time
    expect(getSelectedRows()).toHaveLength(1);

    const rows = getLibraryRows();
    const visited = new Set<HTMLElement>([getSelectedRows()[0]]);

    for (let i = 0; i < rows.length; i++) {
      pressKey(KEYS.ARROW_DOWN);
      expect(getSelectedRows()).toHaveLength(1);
      visited.add(getSelectedRows()[0]);
    }

    // arrow down reaches every row and wraps around to the first one
    expect(visited.size).toBe(3);
    expect(getSelectedRows()[0]).toBe(rows[0]);

    // Enter inserts the highlighted item, not another one with the same name
    pressKey(KEYS.ARROW_DOWN);
    pressKey(KEYS.ARROW_DOWN);
    const highlightedIndex = rows.indexOf(getSelectedRows()[0]);
    expect(highlightedIndex).toBe(2);

    pressKey(KEYS.ENTER);

    expect(rows[highlightedIndex].textContent).toContain("Twin Widget Extra");

    await waitFor(() => {
      expect(h.elements).toHaveLength(1);
    });
    expect(h.elements[0].type).toBe("diamond");
  });
});
