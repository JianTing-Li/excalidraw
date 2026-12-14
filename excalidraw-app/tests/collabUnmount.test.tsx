import { syncInvalidIndices } from "@excalidraw/element";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import { act, render, waitFor } from "@excalidraw/excalidraw/tests/test-utils";
import { vi } from "vitest";

import ExcalidrawApp from "../App";
import { appJotaiStore } from "../app-jotai";
import { INITIAL_SCENE_UPDATE_TIMEOUT } from "../app_constants";
import { collabAPIAtom } from "../collab/Collab";

import type { CollabAPI } from "../collab/Collab";

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, Set<(...args: any[]) => void>>();
  const socket = {
    id: "socket",
    close: vi.fn(),
    on: (event: string, handler: (...args: any[]) => void) => {
      if (!handlers.has(event)) {
        handlers.set(event, new Set());
      }
      handlers.get(event)!.add(handler);
    },
    once: () => {},
    off: (event: string) => {
      handlers.delete(event);
    },
    emit: () => {},
    // the reconnect pacing sets these
    io: {
      reconnectionDelay: () => {},
      randomizationFactor: () => {},
      reconnectionDelayMax: () => {},
    },
  };
  return {
    socket,
    handlers,
    connect: vi.fn(() => socket),
    trigger: (event: string, ...args: unknown[]) =>
      handlers.get(event)?.forEach((handler) => handler(...args)),
    saveToFirebase: vi.fn(),
  };
});

vi.mock("../../excalidraw-app/data/firebase.ts", () => ({
  loadFromFirebase: async () => null,
  saveToFirebase: mocks.saveToFirebase,
  isSavedToFirebase: () => true,
  loadFilesFromFirebase: async () => ({ loadedFiles: [], erroredFiles: [] }),
  saveFilesToFirebase: async () => ({
    savedFiles: new Map(),
    erroredFiles: new Map(),
  }),
}));

vi.mock("socket.io-client", () => ({ default: mocks.connect }));

// a valid AES-GCM key, scene updates are encrypted with it
const ROOM = { roomId: "room", roomKey: "sTdLvMC_M3V8_vGa3UVRDg" };

const joinRoom = async () => {
  const app = await render(<ExcalidrawApp />);

  act(() => {
    window.collab.startCollaboration(ROOM);
  });
  await waitFor(() => {
    expect(mocks.handlers.has("first-in-room")).toBe(true);
  });
  await act(async () => {
    mocks.trigger("first-in-room");
  });
  await waitFor(() => {
    expect(window.collab.portal.socketInitialized).toBe(true);
  });

  return app;
};

describe("collaboration when unmounted", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.socket.close.mockClear();
    mocks.connect.mockClear();
    mocks.saveToFirebase.mockReset();
    mocks.saveToFirebase.mockResolvedValue(null);
  });

  it("closes its connection", async () => {
    const { unmount } = await joinRoom();
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(mocks.socket.close).not.toHaveBeenCalled();

    unmount();

    expect(mocks.socket.close).toHaveBeenCalledTimes(1);
    expect(appJotaiStore.get(collabAPIAtom)).toBe(null);
  });

  it("saves what changed since the last save", async () => {
    await joinRoom();

    const saves: { roomId: string | null; ids: string[] }[] = [];
    mocks.saveToFirebase.mockImplementation(
      async (portal: { roomId: string | null }, elements: { id: string }[]) => {
        saves.push({
          roomId: portal.roomId,
          ids: elements.map((element) => element.id),
        });
        return null;
      },
    );

    API.updateScene({
      elements: syncInvalidIndices([
        API.createElement({
          type: "rectangle",
          id: "local",
          width: 100,
          height: 100,
        }),
      ]),
    });
    // saves are batched
    expect(saves).toEqual([]);

    // as on a hot reload: the editor stays, only `Collab` is replaced
    await act(async () => {
      window.collab.componentWillUnmount();
    });

    expect(saves).toEqual([{ roomId: ROOM.roomId, ids: ["local"] }]);
    expect(mocks.socket.close).toHaveBeenCalledTimes(1);
    expect(appJotaiStore.get(collabAPIAtom)).toBe(null);
  });

  it("doesn't set up a room it was still joining", async () => {
    const { unmount } = await render(<ExcalidrawApp />);
    const { collab } = window;

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      // nobody answers: the room would be set up after a timeout
      act(() => {
        collab.startCollaboration(ROOM);
      });
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(mocks.connect).toHaveBeenCalledTimes(1);

      unmount();
      await act(() =>
        vi.advanceTimersByTimeAsync(INITIAL_SCENE_UPDATE_TIMEOUT + 1000),
      );

      expect(collab.portal.socketInitialized).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't connect anymore", async () => {
    const { unmount } = await render(<ExcalidrawApp />);
    const { collab } = window;

    // unmounted while the socket client is loading
    let joining: ReturnType<typeof collab.startCollaboration>;
    act(() => {
      joining = collab.startCollaboration(ROOM);
    });
    unmount();
    expect(await joining!).toBe(null);

    expect(await collab.startCollaboration(ROOM)).toBe(null);

    expect(mocks.connect).not.toHaveBeenCalled();
  });
});

describe("collaboration API", () => {
  it("is published on mount", async () => {
    await render(<ExcalidrawApp />);

    const collabAPI = appJotaiStore.get(collabAPIAtom);
    expect(collabAPI).not.toBe(null);
    expect(collabAPI!.startCollaboration).toBe(
      window.collab.startCollaboration,
    );
  });

  it("is withdrawn on unmount", async () => {
    const { unmount } = await render(<ExcalidrawApp />);
    expect(appJotaiStore.get(collabAPIAtom)).not.toBe(null);

    unmount();

    expect(appJotaiStore.get(collabAPIAtom)).toBe(null);
  });

  it("is a new one after a remount", async () => {
    const first = await render(<ExcalidrawApp />);
    const firstAPI = appJotaiStore.get(collabAPIAtom);
    first.unmount();

    await render(<ExcalidrawApp />);

    const secondAPI = appJotaiStore.get(collabAPIAtom);
    expect(secondAPI).not.toBe(null);
    expect(secondAPI).not.toBe(firstAPI);
    expect(secondAPI!.startCollaboration).toBe(
      window.collab.startCollaboration,
    );
  });

  it("of a newer instance stays when an older one unmounts", async () => {
    const older = await render(<ExcalidrawApp />);
    const olderAPI = appJotaiStore.get(collabAPIAtom);

    await render(<ExcalidrawApp />);
    const newerAPI = appJotaiStore.get(collabAPIAtom);
    expect(newerAPI).not.toBe(null);
    expect(newerAPI).not.toBe(olderAPI);

    older.unmount();

    expect(appJotaiStore.get(collabAPIAtom)).toBe(newerAPI);
  });

  it("set by someone else stays when an instance unmounts", async () => {
    const { unmount } = await render(<ExcalidrawApp />);
    const other = {} as CollabAPI;
    appJotaiStore.set(collabAPIAtom, other);

    unmount();

    expect(appJotaiStore.get(collabAPIAtom)).toBe(other);
    appJotaiStore.set(collabAPIAtom, null);
  });
});
