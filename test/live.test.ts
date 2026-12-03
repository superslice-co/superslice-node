import { describe, expect, it } from "vitest";
import Superslice, { NotFoundError } from "../src/index.js";

const live = process.env.SUPERSLICE_API_KEY && process.env.SUPERSLICE_BASE_URL;

describe.skipIf(!live)("live smoke test", () => {
  const client = () => new Superslice({ baseUrl: process.env.SUPERSLICE_BASE_URL });

  it("walks the catalogue, slices and a missing slice", async () => {
    const c = client();
    const engines = await c.engines.list();
    expect(engines.data.length).toBeGreaterThan(0);
    const bambu = engines.data.find((e) => e.slicer === "bambu-studio" && e.status === "active")!;
    expect(bambu).toBeDefined();
    const printers = await c.engines.printers(bambu.id);
    expect(printers.data.length).toBeGreaterThan(0);
    expect((await c.slices.list({ limit: 1 })).data).toBeInstanceOf(Array);
    await expect(c.slices.get("job_does_not_exist")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("creates a slice from cube.stl and gets it back", async () => {
    const c = client();
    // The org may allow only some releases, so take the one a request without engine_release runs on.
    const slicer = (await c.slicers.list()).data.find((s) => s.slicer === "bambu-studio")!;
    const release = slicer.default_engine_release!;
    expect(release).toBeTruthy();
    const printer = (await c.engines.printers(release)).data.find((p) => !p.unsupported && p.default_process && p.default_filament)!;
    const created = await c.slices.create(
      {
        slicer: "bambu-studio",
        engine_release: release,
        printer: printer.name,
        process: printer.default_process!,
        filament: printer.default_filament!,
        ...(printer.plate_types?.length ? { plate_type: printer.plate_types[0] } : {}),
        file: new URL("./cube.stl", import.meta.url).pathname,
      },
      { idempotencyKey: `sdk-node-smoke-${Date.now()}` },
    );
    expect(created.id).toBeTruthy();
    const got = await c.slices.get(created.id);
    expect(got.id).toBe(created.id);
    expect(["queued", "processing", "succeeded"]).toContain(got.status);
  });
});
