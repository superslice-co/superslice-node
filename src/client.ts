import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { ConnectionError, SupersliceError, TimeoutError, errorFromResponse } from "./errors.js";
import type {
  EngineList, FilamentList, Model, PlateTypeList, Preset, PresetList, PricingResponse, PricingRulesInput,
  PrinterList, ProcessList, Slice, SliceList, SliceSettings, ModelRef, Slicer, SlicerList, SlicerName, SlicerUpdate,
} from "./types.js";
import { Webhooks } from "./webhooks.js";

export const VERSION = "1.1.4";

export interface SupersliceOptions {
  /** Defaults to the SUPERSLICE_API_KEY environment variable. */
  apiKey?: string;
  /** Default https://api.superslice.co */
  baseUrl?: string;
  /** Per-request timeout in milliseconds. Default 60000. */
  timeout?: number;
  /** Retries after the first attempt. Default 2. */
  maxRetries?: number;
  /** Replace the global fetch, for tests or proxies. */
  fetch?: typeof fetch;
}

type Streamish = AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>;
/** A file path, bytes, a Blob, or a stream. */
export type FileInput = string | Uint8Array | ArrayBuffer | Blob | Streamish;

export type SliceCreateParams = SliceSettings & {
  /** Upload this file. Leave out `model` when you set it. */
  file?: FileInput;
  /** Name for the uploaded file. Defaults to the path's basename, a Blob's name, or `model.stl`. */
  filename?: string;
  /** Reuse a model (`{ id }`) or link one (`{ source_url, filename? }`). Needed without `file`. */
  model?: ModelRef;
};

export interface RequestOptions {
  idempotencyKey?: string;
}

export interface WaitOptions {
  /** Milliseconds between polls. Default 2000. */
  interval?: number;
  /** Milliseconds before giving up. Default 600000. */
  timeout?: number;
}

interface Req {
  query?: Record<string, string | number | undefined>;
  json?: unknown;
  form?: () => Promise<FormData>;
  headers?: Record<string, string>;
  retryable?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const enc = encodeURIComponent;

async function toBlob(file: FileInput, filename?: string): Promise<{ blob: Blob; name: string }> {
  if (typeof file === "string") {
    return { blob: new Blob([await readFile(file)]), name: filename ?? basename(file) };
  }
  if (file instanceof Blob) {
    return { blob: file, name: filename ?? ((file as { name?: string }).name || "model.stl") };
  }
  if (file instanceof ArrayBuffer || ArrayBuffer.isView(file)) {
    return { blob: new Blob([file as BlobPart]), name: filename ?? "model.stl" };
  }
  const parts: Uint8Array[] = [];
  if (typeof (file as ReadableStream).getReader === "function") {
    const reader = (file as ReadableStream<Uint8Array>).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
    }
  } else {
    for await (const chunk of file as AsyncIterable<Uint8Array>) parts.push(chunk);
  }
  return { blob: new Blob(parts as BlobPart[]), name: filename ?? "model.stl" };
}

export class Superslice {
  readonly slices: Slices;
  readonly models: Models;
  readonly engines: Engines;
  readonly presets: Presets;
  readonly pricing: Pricing;
  readonly slicers: Slicers;
  readonly webhooks = new Webhooks();

  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeout: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: SupersliceOptions = {}) {
    const key = options.apiKey ?? process.env.SUPERSLICE_API_KEY;
    if (!key) {
      throw new SupersliceError("No API key. Pass { apiKey } or set the SUPERSLICE_API_KEY environment variable.");
    }
    this.apiKey = key;
    this.baseUrl = (options.baseUrl ?? "https://api.superslice.co").replace(/\/+$/, "");
    this.timeout = options.timeout ?? 60_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.fetchImpl = options.fetch ?? ((...a) => fetch(...a));
    this.slices = new Slices(this);
    this.models = new Models(this);
    this.engines = new Engines(this);
    this.presets = new Presets(this);
    this.pricing = new Pricing(this);
    this.slicers = new Slicers(this);
  }

  /** @internal */
  async request<T>(method: string, path: string, req: Req = {}): Promise<T> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(req.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    const retryable = req.retryable ?? method !== "POST";

    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.apiKey}`,
        "User-Agent": `superslice-node/${VERSION}`,
        Accept: "application/json",
        ...req.headers,
      };
      let body: string | FormData | undefined;
      if (req.form) body = await req.form();
      else if (req.json !== undefined) {
        body = JSON.stringify(req.json);
        headers["Content-Type"] = "application/json";
      }

      let res: Response;
      try {
        res = await this.fetchImpl(url, { method, headers, body, signal: AbortSignal.timeout(this.timeout) });
      } catch (err) {
        const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
        if (retryable && attempt < this.maxRetries) {
          await sleep(500 * 2 ** attempt);
          continue;
        }
        throw timedOut
          ? new TimeoutError(`Request timed out after ${this.timeout} ms`, { cause: err })
          : new ConnectionError(`Could not reach ${url.origin}: ${(err as Error).message}`, { cause: err });
      }

      if (res.ok) {
        if (res.status === 204) return undefined as T;
        return (await res.json()) as T;
      }

      const text = await res.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* keep the raw text */
      }
      const ra = res.headers.get("retry-after");
      const retryAfter = ra !== null && ra !== "" && Number.isFinite(Number(ra)) ? Number(ra) : undefined;

      if (retryable && attempt < this.maxRetries) {
        if (res.status === 429) {
          await sleep((retryAfter ?? 1) * 1000);
          continue;
        }
        if (res.status >= 500) {
          await sleep(500 * 2 ** attempt);
          continue;
        }
      }
      throw errorFromResponse(res.status, parsed, retryAfter);
    }
  }
}

class Slices {
  constructor(private readonly c: Superslice) {}

  /**
   * Queue a slice. With `file` it uploads multipart; otherwise it sends JSON and needs `model`.
   * Retries only happen when you pass an idempotency key.
   */
  async create(params: SliceCreateParams, options: RequestOptions = {}): Promise<Slice> {
    const { file, filename, ...settings } = params;
    const headers: Record<string, string> = {};
    if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
    const retryable = Boolean(options.idempotencyKey);
    if (file === undefined) {
      return this.c.request("POST", "/v1/slices", { json: settings, headers, retryable });
    }
    const { blob, name } = await toBlob(file, filename);
    const { model: _ignored, ...uploadSettings } = settings;
    return this.c.request("POST", "/v1/slices", {
      headers,
      retryable,
      form: async () => {
        const f = new FormData();
        f.append("file", blob, name);
        f.append("request", JSON.stringify(uploadSettings));
        return f;
      },
    });
  }

  get(id: string): Promise<Slice> {
    return this.c.request("GET", `/v1/slices/${enc(id)}`);
  }

  list(params: { limit?: number; cursor?: string } = {}): Promise<SliceList> {
    return this.c.request("GET", "/v1/slices", { query: params });
  }

  /** Every slice, newest first, fetching pages as you iterate. */
  async *listAll(params: { limit?: number } = {}): AsyncGenerator<Slice, void, undefined> {
    let cursor: string | undefined;
    do {
      const page = await this.list({ ...params, cursor });
      yield* page.data;
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
  }

  /** Poll until the slice is `succeeded` or `failed`. A failed slice is returned, not thrown: read `error`. */
  async wait(id: string, options: WaitOptions = {}): Promise<Slice> {
    const interval = options.interval ?? 2000;
    const deadline = Date.now() + (options.timeout ?? 600_000);
    for (;;) {
      const slice = await this.get(id);
      if (slice.status === "succeeded" || slice.status === "failed") return slice;
      if (Date.now() + interval > deadline) {
        throw new TimeoutError(`Slice ${id} did not finish in time (last status: ${slice.status})`);
      }
      await sleep(interval);
    }
  }
}

class Models {
  constructor(private readonly c: Superslice) {}
  get(id: string): Promise<Model> {
    return this.c.request("GET", `/v1/models/${enc(id)}`);
  }
  delete(id: string): Promise<Model> {
    return this.c.request("DELETE", `/v1/models/${enc(id)}`);
  }
}

class Engines {
  constructor(private readonly c: Superslice) {}
  /** Pass { status: "all" } to include retired releases. */
  list(params: { status?: "all" } = {}): Promise<EngineList> {
    return this.c.request("GET", "/v1/engines", { query: params });
  }
  printers(release: string): Promise<PrinterList> {
    return this.c.request("GET", `/v1/engines/${enc(release)}/printers`);
  }
  processes(release: string, printer: string): Promise<ProcessList> {
    return this.c.request("GET", `/v1/engines/${enc(release)}/processes`, { query: { printer } });
  }
  filaments(release: string, printer: string): Promise<FilamentList> {
    return this.c.request("GET", `/v1/engines/${enc(release)}/filaments`, { query: { printer } });
  }
  plateTypes(release: string, printer: string): Promise<PlateTypeList> {
    return this.c.request("GET", `/v1/engines/${enc(release)}/plate-types`, { query: { printer } });
  }
}

class Presets {
  constructor(private readonly c: Superslice) {}

  /** Upload a preset file (.json, .zip, .bbscfg, .bbsflmt, .elegoo_printer, .elegoo_filament, .orca_printer, .orca_filament or .ini). `slicer` is needed except for .ini. */
  create(file: FileInput, slicer?: SlicerName, options: { filename?: string } = {}): Promise<PresetList> {
    return this.c.request("POST", "/v1/presets", {
      form: async () => {
        const { blob, name } = await toBlob(file, options.filename);
        const f = new FormData();
        f.append("file", blob, name);
        if (slicer) f.append("slicer", slicer);
        return f;
      },
    });
  }
  list(): Promise<PresetList> {
    return this.c.request("GET", "/v1/presets");
  }
  get(id: string): Promise<Preset> {
    return this.c.request("GET", `/v1/presets/${enc(id)}`);
  }
  update(id: string, body: { name: string }): Promise<Preset> {
    return this.c.request("PATCH", `/v1/presets/${enc(id)}`, { json: body });
  }
  delete(id: string): Promise<void> {
    return this.c.request("DELETE", `/v1/presets/${enc(id)}`);
  }
}

class Pricing {
  constructor(private readonly c: Superslice) {}
  get(): Promise<PricingResponse> {
    return this.c.request("GET", "/v1/pricing");
  }
  set(rules: PricingRulesInput): Promise<PricingResponse> {
    return this.c.request("PUT", "/v1/pricing", { json: rules });
  }
  delete(): Promise<void> {
    return this.c.request("DELETE", "/v1/pricing");
  }
}

class Slicers {
  constructor(private readonly c: Superslice) {}
  list(): Promise<SlicerList> {
    return this.c.request("GET", "/v1/slicers");
  }
  update(slicer: SlicerName, body: SlicerUpdate): Promise<Slicer> {
    return this.c.request("PUT", `/v1/slicers/${enc(slicer)}`, { json: body });
  }
}

export type { Slices, Models, Engines, Presets, Pricing, Slicers };
