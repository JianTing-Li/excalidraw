import React, { useMemo, useState } from "react";
import { vi } from "vitest";

import { Excalidraw, useHandleLibrary } from "../index";

import { render, waitFor } from "./test-utils";

import type {
  LibraryMigrationAdapter,
  LibraryPersistenceAdapter,
} from "../data/library";
import type { ExcalidrawImperativeAPI, LibraryItems } from "../types";

describe("useHandleLibrary", () => {
  it("should load an empty library when there's nothing to migrate and the adapter fails to load", async () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const adapter: LibraryPersistenceAdapter = {
      load: vi.fn(async ({ source }) => {
        if (source === "load") {
          throw new Error("adapter load failed");
        }
        return null;
      }),
      save: vi.fn(),
    };

    const migrationAdapter: LibraryMigrationAdapter = {
      load: vi.fn(() => null),
      clear: vi.fn(),
    };

    let initialLoad: Promise<LibraryItems> | null = null;

    const Host = () => {
      const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);

      // capture the promise of the initial library load
      const excalidrawAPI = useMemo(
        () =>
          api && {
            ...api,
            updateLibrary: (opts: Parameters<typeof api.updateLibrary>[0]) => {
              const promise = api.updateLibrary(opts);
              initialLoad ??= promise;
              return promise;
            },
          },
        [api],
      );

      useHandleLibrary({ excalidrawAPI, adapter, migrationAdapter });

      return <Excalidraw onExcalidrawAPI={setApi} />;
    };

    await render(<Host />);

    await waitFor(() => expect(initialLoad).not.toBe(null));

    await expect(initialLoad).resolves.toEqual([]);

    const loadCalls = vi
      .mocked(adapter.load)
      .mock.calls.filter(([{ source }]) => source === "load");
    expect(loadCalls).toHaveLength(1);
    expect(migrationAdapter.load).toHaveBeenCalledTimes(1);
    expect(migrationAdapter.clear).not.toHaveBeenCalled();
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "couldn't migrate legacy library data: adapter load failed",
    );
    expect(consoleErrorSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("error during library migration"),
    );

    consoleErrorSpy.mockRestore();
  });
});
