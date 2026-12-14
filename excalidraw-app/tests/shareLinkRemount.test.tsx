import { act, render } from "@excalidraw/excalidraw/tests/test-utils";
import { vi } from "vitest";

import ExcalidrawApp from "../App";

const mocks = vi.hoisted(() => ({
  importFromBackend: vi.fn(async () => ({ elements: [] })),
}));

vi.mock("../../excalidraw-app/data/firebase.ts", () => ({
  loadFromFirebase: async () => null,
  saveToFirebase: async () => null,
  isSavedToFirebase: () => true,
  loadFilesFromFirebase: async () => ({ loadedFiles: [], erroredFiles: [] }),
  saveFilesToFirebase: async () => ({
    savedFiles: new Map(),
    erroredFiles: new Map(),
  }),
}));

vi.mock("../data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../data")>()),
  importFromBackend: mocks.importFromBackend,
}));

describe("share link after a remount", () => {
  afterEach(() => {
    window.history.replaceState({}, "", "/");
  });

  it("is imported once", async () => {
    // a first app leaves its collaboration behind in the shared store
    const { unmount } = await render(<ExcalidrawApp />);
    unmount();
    mocks.importFromBackend.mockClear();

    window.history.replaceState({}, "", "/#json=scene,key");
    await render(<ExcalidrawApp />);
    // let any import started after the first one get going
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

    expect(mocks.importFromBackend).toHaveBeenCalledTimes(1);
    expect(mocks.importFromBackend).toHaveBeenCalledWith("scene", "key");
  });
});
