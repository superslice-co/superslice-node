import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import Superslice, {
  AuthenticationError, ConflictError, ConnectionError, InvalidRequestError, NotFoundError, PermissionError,
  PlanLimitError, RateLimitError, RetiredError, ServerError, SignatureVerificationError, SupersliceError, TimeoutError, VERSION,
} from "../src/index.js";
import { mockServer, problem, type Reply } from "./mock.js";

const settings = {
  slicer: "bambu-studio" as const,
  printer: "Bambu Lab A1 0.4 nozzle",
  process: "0.20mm Standard @BBL A1",
  filament: "Bambu PLA Basic @BBL A1",
};
const slice = (status: string, id = "job_1") => ({ id, status });

let closers: Array<() => Promise<void>> = [];
async function setup(replies: Reply[] | ((r: any, n: number) => Reply), opts: object = {}) {
  const m = await mockServer(replies);
  closers.push(m.close);
  const client = new Superslice({ apiKey: "sk_test", baseUrl: m.baseUrl, ...opts });
  return { ...m, client };
}
afterEach(async () => {
  await Promise.all(closers.map((c) => c()));
  closers = [];
});

describe("client", () => {
  it("fails at construction without a key", () => {
    const old = process.env.SUPERSLICE_API_KEY;
    delete process.env.SUPERSLICE_API_KEY;
    expect(() => new Superslice()).toThrow(/API key/);
    process.env.SUPERSLICE_API_KEY = "sk_env";
    expect(() => new Superslice()).not.toThrow();
    if (old === undefined) delete process.env.SUPERSLICE_API_KEY;
    else process.env.SUPERSLICE_API_KEY = old;
  });

  it("sends auth and user-agent headers", async () => {
    const { client, seen } = await setup([{ json: { data: [] } }]);
    await client.engines.list();
    expect(seen[0].headers.authorization).toBe("Bearer sk_test");
    expect(seen[0].headers["user-agent"]).toBe(`superslice-node/${VERSION}`);
  });

  it("asks for retired releases with status=all", async () => {
    const { client, seen } = await setup([{ json: { data: [] } }]);
    await client.engines.list({ status: "all" });
    expect(seen[0].url).toContain("/v1/engines?status=all");
  });

  it("url-encodes a release with @ and +", async () => {
    const { client, seen } = await setup([{ json: { data: [] } }]);
    await client.engines.printers("bambu-studio@02.09.01.70+02.09.00.74");
    await client.engines.processes("bambu-studio@02.09.01.70+02.09.00.74", "Bambu Lab A1 0.4 nozzle");
    expect(seen[0].url).toBe("/v1/engines/bambu-studio%4002.09.01.70%2B02.09.00.74/printers");
    expect(seen[1].url).toBe(
      "/v1/engines/bambu-studio%4002.09.01.70%2B02.09.00.74/processes?printer=Bambu+Lab+A1+0.4+nozzle",
    );
  });

  it("covers the catalogue, models, presets, pricing and slicers routes", async () => {
    const { client, seen } = await setup((r) => (r.method === "DELETE" && r.url.includes("presets") ? { status: 204 } : { json: {} }));
    await client.engines.filaments("r", "p");
    await client.engines.plateTypes("r", "p");
    await client.models.get("mdl_1");
    await client.models.delete("mdl_1");
    await client.presets.list();
    await client.presets.get("pst_1");
    await client.presets.update("pst_1", { name: "x" });
    expect(await client.presets.delete("pst_1")).toBeUndefined();
    await client.pricing.get();
    await client.pricing.set({ enabled: true, currency: "USD", minimum: "5", lines: [] });
    await client.pricing.delete();
    await client.slicers.list();
    await client.slicers.update("prusa-slicer", { mode: "pick", versions: [{ app_version: "2.9.1", presets: "latest" }] });
    expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET /v1/engines/r/filaments?printer=p",
      "GET /v1/engines/r/plate-types?printer=p",
      "GET /v1/models/mdl_1",
      "DELETE /v1/models/mdl_1",
      "GET /v1/presets",
      "GET /v1/presets/pst_1",
      "PATCH /v1/presets/pst_1",
      "DELETE /v1/presets/pst_1",
      "GET /v1/pricing",
      "PUT /v1/pricing",
      "DELETE /v1/pricing",
      "GET /v1/slicers",
      "PUT /v1/slicers/prusa-slicer",
    ]);
    expect(JSON.parse(seen[9].body.toString())).toMatchObject({ currency: "USD" });
    expect(seen[9].headers["content-type"]).toBe("application/json");
  });
});

describe("slices.create", () => {
  it("uploads a file as multipart with file and request parts", async () => {
    const { client, seen } = await setup([{ status: 202, json: slice("queued") }], {});
    const out = await client.slices.create({ ...settings, file: new URL("./cube.stl", import.meta.url).pathname, metadata: { order: "1" } });
    expect(out.id).toBe("job_1");
    const ct = seen[0].headers["content-type"]!;
    expect(ct).toMatch(/^multipart\/form-data; boundary=/);
    const body = seen[0].body.toString("latin1");
    expect(body).toContain('name="file"; filename="cube.stl"');
    expect(body).toContain("solid cube");
    expect(body).toContain('name="request"');
    const json = body.match(/name="request"\r\n\r\n(.*)\r\n--/s)![1];
    expect(JSON.parse(json)).toEqual({ ...settings, metadata: { order: "1" } });
  });

  it("accepts bytes with a filename, and drops model when uploading", async () => {
    const { client, seen } = await setup([{ status: 202, json: slice("queued") }]);
    const bytes = readFileSync(new URL("./cube.stl", import.meta.url));
    await client.slices.create({ ...settings, file: new Uint8Array(bytes), filename: "a.stl", model: { id: "mdl_x" } });
    const body = seen[0].body.toString("latin1");
    expect(body).toContain('filename="a.stl"');
    expect(body).not.toContain("mdl_x");
  });

  it("accepts a stream", async () => {
    const { client, seen } = await setup([{ status: 202, json: slice("queued") }]);
    async function* gen() { yield new TextEncoder().encode("solid "); yield new TextEncoder().encode("streamed"); }
    await client.slices.create({ ...settings, file: gen() });
    expect(seen[0].body.toString("latin1")).toContain("solid streamed");
  });

  it("sends JSON with model and an Idempotency-Key header", async () => {
    const { client, seen } = await setup([{ status: 202, json: slice("awaiting_model") }]);
    await client.slices.create({ ...settings, model: { source_url: "https://x.test/a", filename: "a.stl" } }, { idempotencyKey: "k1" });
    expect(seen[0].headers["content-type"]).toBe("application/json");
    expect(seen[0].headers["idempotency-key"]).toBe("k1");
    expect(JSON.parse(seen[0].body.toString()).model).toEqual({ source_url: "https://x.test/a", filename: "a.stl" });
  });

  it("does not retry POST /v1/slices without an idempotency key", async () => {
    const { client, seen } = await setup([problem(500, "internal_error"), { status: 202, json: slice("queued") }]);
    await expect(client.slices.create({ ...settings, model: { id: "mdl_1" } })).rejects.toBeInstanceOf(ServerError);
    expect(seen).toHaveLength(1);
  });

  it("retries POST /v1/slices with an idempotency key", async () => {
    const { client, seen } = await setup([problem(500, "internal_error"), { status: 202, json: slice("queued") }]);
    const out = await client.slices.create({ ...settings, model: { id: "mdl_1" } }, { idempotencyKey: "k" });
    expect(out.status).toBe("queued");
    expect(seen).toHaveLength(2);
  });
});

describe("errors", () => {
  const cases: Array<[number, string, new (...a: any[]) => SupersliceError]> = [
    [400, "invalid_request", InvalidRequestError],
    [401, "unauthorized", AuthenticationError],
    [402, "slice_limit_reached", PlanLimitError],
    [403, "forbidden", PermissionError],
    [404, "not_found", NotFoundError],
    [409, "idempotency_conflict", ConflictError],
    [410, "engine_release_retired", RetiredError],
    [413, "model_too_large", InvalidRequestError],
    [429, "rate_limited", RateLimitError],
    [500, "internal_error", ServerError],
  ];
  for (const [status, code, cls] of cases) {
    it(`maps ${status} to ${cls.name}`, async () => {
      const { client } = await setup([problem(status, code, { errors: [{ path: "slicer", message: "bad" }] })], { maxRetries: 0 });
      const err = await client.slices.get("job_1").catch((e) => e);
      expect(err).toBeInstanceOf(cls);
      expect(err).toBeInstanceOf(SupersliceError);
      expect(err).toMatchObject({ status, code, title: `title of ${code}` });
      expect(err.errors).toEqual([{ path: "slicer", message: "bad" }]);
      expect(err.body.code).toBe(code);
    });
  }

  it("carries retryAfter", async () => {
    const { client } = await setup([{ ...problem(429, "rate_limited"), headers: { "Retry-After": "7" } }], { maxRetries: 0 });
    expect(await client.slices.get("x").catch((e) => e)).toMatchObject({ retryAfter: 7 });
  });

  it("tolerates a non-JSON error body", async () => {
    const { client } = await setup((_r) => ({ status: 502 }), { maxRetries: 0 });
    const err = await client.slices.get("x").catch((e) => e);
    expect(err).toBeInstanceOf(ServerError);
  });

  it("raises ConnectionError when the socket dies", async () => {
    const { client, seen } = await setup([{ destroy: true }], { maxRetries: 1 });
    await expect(client.slices.get("x")).rejects.toBeInstanceOf(ConnectionError);
    expect(seen).toHaveLength(2);
  });

  it("raises TimeoutError on a slow server", async () => {
    const m = await mockServer([{ json: {} }]);
    closers.push(m.close);
    const slow = new Superslice({ apiKey: "k", baseUrl: m.baseUrl, timeout: 20, maxRetries: 0, fetch: (i, init) => new Promise((_, rej) => init!.signal!.addEventListener("abort", () => rej(init!.signal!.reason))) });
    await expect(slow.slices.get("x")).rejects.toBeInstanceOf(TimeoutError);
  });
});

describe("retries", () => {
  it("honours Retry-After on 429", async () => {
    const { client, seen } = await setup([{ ...problem(429, "rate_limited"), headers: { "Retry-After": "1" } }, { json: slice("queued") }]);
    const t = Date.now();
    await client.slices.get("job_1");
    expect(seen).toHaveLength(2);
    expect(Date.now() - t).toBeGreaterThanOrEqual(950);
  });

  it("backs off on 5xx and gives up after maxRetries", async () => {
    const { client, seen } = await setup([problem(503, "internal_error")], { maxRetries: 2 });
    const t = Date.now();
    await expect(client.slices.get("x")).rejects.toBeInstanceOf(ServerError);
    expect(seen).toHaveLength(3);
    expect(Date.now() - t).toBeGreaterThanOrEqual(1450); // 0.5 s + 1 s
  });
});

describe("pagination and wait", () => {
  it("listAll follows next_cursor", async () => {
    const { client, seen } = await setup((r) =>
      r.url.includes("cursor=c1")
        ? { json: { data: [slice("queued", "b")], next_cursor: null } }
        : { json: { data: [slice("queued", "a")], next_cursor: "c1" } },
    );
    const ids: string[] = [];
    for await (const s of client.slices.listAll({ limit: 1 })) ids.push(s.id);
    expect(ids).toEqual(["a", "b"]);
    expect(seen[0].url).toBe("/v1/slices?limit=1");
    expect(seen[1].url).toBe("/v1/slices?limit=1&cursor=c1");
  });

  it("wait polls until succeeded", async () => {
    const { client, seen } = await setup([{ json: slice("queued") }, { json: slice("processing") }, { json: slice("succeeded") }]);
    const out = await client.slices.wait("job_1", { interval: 10 });
    expect(out.status).toBe("succeeded");
    expect(seen).toHaveLength(3);
  });

  it("wait returns a failed slice instead of throwing", async () => {
    const { client } = await setup([{ json: { ...slice("failed"), error: { code: "model_unreadable", message: "x" } } }]);
    const out = await client.slices.wait("job_1", { interval: 10 });
    expect(out.error?.code).toBe("model_unreadable");
  });

  it("wait times out", async () => {
    const { client } = await setup([{ json: slice("queued") }]);
    await expect(client.slices.wait("job_1", { interval: 10, timeout: 50 })).rejects.toBeInstanceOf(TimeoutError);
  });
});

describe("webhooks.verify", () => {
  const secret = "whsec_test";
  const body = JSON.stringify({ event: "slice.completed", event_id: "evt_1", created_at: "x", data: { id: "job_1" } });
  const sign = (b: string, t: number, s = secret) => createHmac("sha256", s).update(`${t}.${b}`).digest("hex");
  const now = () => Math.floor(Date.now() / 1000);
  const client = new Superslice({ apiKey: "k" });

  it("accepts a valid signature, string or bytes", () => {
    const t = now();
    const h = `t=${t},v1=${sign(body, t)}`;
    expect(client.webhooks.verify(secret, h, body).event_id).toBe("evt_1");
    expect(client.webhooks.unwrap(secret, h, Buffer.from(body)).event).toBe("slice.completed");
  });
  it("rejects a tampered body", () => {
    const t = now();
    expect(() => client.webhooks.verify(secret, `t=${t},v1=${sign(body, t)}`, body + " ")).toThrow(SignatureVerificationError);
  });
  it("rejects the wrong secret", () => {
    const t = now();
    expect(() => client.webhooks.verify(secret, `t=${t},v1=${sign(body, t, "other")}`, body)).toThrow(SignatureVerificationError);
  });
  it("rejects an old timestamp but honours toleranceSeconds", () => {
    const t = now() - 600;
    const h = `t=${t},v1=${sign(body, t)}`;
    expect(() => client.webhooks.verify(secret, h, body)).toThrow(/tolerance/);
    expect(client.webhooks.verify(secret, h, body, { toleranceSeconds: 900 }).event_id).toBe("evt_1");
  });
  it("accepts when any of two v1 values matches", () => {
    const t = now();
    expect(client.webhooks.verify(secret, `t=${t},v1=${"0".repeat(64)},v1=${sign(body, t)}`, body).event_id).toBe("evt_1");
  });
  it("rejects missing or malformed headers", () => {
    expect(() => client.webhooks.verify(secret, undefined, body)).toThrow(SignatureVerificationError);
    expect(() => client.webhooks.verify(secret, "garbage", body)).toThrow(SignatureVerificationError);
  });
});
