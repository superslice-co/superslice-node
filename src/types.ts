// Shapes from the Superslice OpenAPI spec. Every response type carries an index
// signature so fields the API adds later do not break parsing.

export type SlicerName = "bambu-studio" | "creality-print" | "elegoo-slicer" | "orca-slicer" | "prusa-slicer";
export type SliceStatus = "awaiting_model" | "queued" | "processing" | "succeeded" | "failed";
export type PresetStatus = "validating" | "ready" | "failed";
export type PriceBasis = "gram" | "hour" | "order" | "percent";

/** A system preset name, or `{ preset_id }` for a partner preset (pst_...). */
export type PresetRef = string | { preset_id: string };

export type ModelRef = { id: string } | { source_url: string; filename?: string };

export interface SliceSettings {
  slicer: SlicerName;
  engine_release?: string;
  printer: PresetRef;
  process: PresetRef;
  filament: PresetRef;
  /** 3MF only: use the preset's process settings, the file's own, or both as two paired slices. */
  model_settings?: "preset" | "model" | "both";
  plate_type?: string;
  /** The model's size in percent, 10 to 1000; 100 is as uploaded. Not on creality-print. */
  scale?: number;
  /** Let the slicer turn the model to print best. bambu-studio, elegoo-slicer and orca-slicer only. */
  orient?: boolean;
  supports?: { enabled?: boolean; type?: string; build_plate_only?: boolean };
  overrides?: Record<string, string>;
  callback_url?: string;
  metadata?: Record<string, unknown>;
}

export interface ProblemDetail {
  path: string;
  message: string;
}

export interface Problem {
  type: string;
  title: string;
  status: number;
  code: string;
  errors?: ProblemDetail[];
  [key: string]: unknown;
}

export interface PriceLine {
  name: string;
  basis: PriceBasis;
  amount: string;
  amount_minor: number;
  [key: string]: unknown;
}

export interface Price {
  currency: string;
  /** The lines plus the minimum adjustment, in the currency's minor unit. */
  total_minor: number;
  lines: PriceLine[];
  minimum_adjustment_minor: number;
  [key: string]: unknown;
}

export interface SliceResult {
  print_time_s: number;
  model_time_s: number | null;
  silent_time_s: number | null;
  filament_g: number;
  filament_mm: number;
  support: {
    enabled: boolean;
    type: string | null;
    build_plate_only: boolean | null;
    filament_g: number | null;
    print_time_s: number | null;
    [key: string]: unknown;
  };
  plates: Array<{
    index: number;
    print_time_s: number;
    model_time_s: number | null;
    silent_time_s: number | null;
    filament_g: number;
    filament_mm: number;
    support_filament_g: number | null;
    [key: string]: unknown;
  }>;
  applied: Record<string, string>;
  [key: string]: unknown;
}

export interface Slice {
  id: string;
  status: SliceStatus;
  model: { id: string; filename: string; bytes: number | null; [key: string]: unknown };
  engine: { release: string; slicer: SlicerName; version: string; profiles: string; [key: string]: unknown };
  preset: { printer: string; process: string; filament: string; plate: string | null; [key: string]: unknown };
  overrides: Record<string, string>;
  /** null when sliced as uploaded. */
  scale: number | null;
  orient: boolean;
  result: SliceResult | null;
  error: { code: string; message: string; [key: string]: unknown } | null;
  /** From the organisation's pricing rules when the slice succeeded; null without rules. */
  price: Price | null;
  settings_source: "preset" | "model" | null;
  paired_slice: { id: string; [key: string]: unknown } | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
  finished_at: string | null;
  [key: string]: unknown;
}

export interface SliceList {
  data: Slice[];
  next_cursor: string | null;
  [key: string]: unknown;
}

export interface Model {
  id: string;
  status: "fetching" | "uploaded" | "failed" | "deleted";
  filename: string;
  format: "stl" | "3mf";
  bytes: number | null;
  sha256: string | null;
  source_url: string | null;
  error: { code: "download_failed"; message: string | null; [key: string]: unknown } | null;
  created_at: string;
  expires_at: string | null;
  [key: string]: unknown;
}

export interface PresetRelease {
  engine_release: string;
  status: PresetStatus;
  error: { code: string; message: string; [key: string]: unknown } | null;
  validated_at: string | null;
  [key: string]: unknown;
}

export interface Preset {
  id: string;
  slicer: SlicerName;
  kind: "machine" | "process" | "filament";
  name: string;
  base: string;
  settings: Record<string, string | string[]>;
  status: PresetStatus;
  releases: PresetRelease[];
  used_in_pricing: string[];
  created_at: string;
  [key: string]: unknown;
}

export interface PresetList {
  data: Preset[];
  [key: string]: unknown;
}

/**
 * A different amount for a line when a slice matches it: a preset (filament, machine or process), supports on or off,
 * a setting the slice changed, or a metadata value it was sent with. The first matching variation wins.
 */
export interface PricingVariation {
  kind: "filament" | "machine" | "process" | "supports" | "setting" | "metadata";
  amount: string;
  /** Preset and setting variations only. */
  slicer?: SlicerName;
  /** A built-in or your own preset's name. */
  preset?: string;
  /** Your own preset's id; stays matched when the preset is renamed. */
  preset_id?: string | null;
  preset_status?: PresetStatus | null;
  /** Setting variations: the setting, such as sparse_infill_density. Metadata variations: the metadata key, such as colour. */
  key?: string;
  /** Supports variations: "on" or "off". Setting and metadata variations: the value that matches. */
  value?: string;
  [key: string]: unknown;
}

export interface PricingLine {
  name: string;
  basis: PriceBasis;
  /** Major units per gram, hour or order; a percentage for basis `percent`. */
  amount: string;
  variations: PricingVariation[];
  [key: string]: unknown;
}

/** What `pricing.set` sends. */
export interface PricingRulesInput {
  enabled: boolean;
  currency: string;
  /** The lowest total a slice is priced at, as a decimal string. */
  minimum: string;
  lines: Array<Omit<PricingLine, "variations"> & { variations?: PricingVariation[] }>;
}

export interface PricingRules extends PricingRulesInput {
  lines: PricingLine[];
  updated_at: string;
  [key: string]: unknown;
}

/** `data` is null when no rules are set. */
export interface PricingResponse {
  data: PricingRules | null;
  [key: string]: unknown;
}

export interface Slicer {
  slicer: SlicerName;
  mode: "off" | "latest" | "pick";
  engine_releases: string[];
  default_engine_release: string | null;
  /** Pick mode: the app versions chosen and how each tracks presets. */
  versions: SlicerVersion[];
  [key: string]: unknown;
}

export interface SlicerVersion {
  app_version: string;
  /** "latest", or the preset version this app version stays on. */
  presets: string;
  /** The release it resolves to now, or null if none is available. */
  engine_release: string | null;
  [key: string]: unknown;
}

export interface SlicerList {
  data: Slicer[];
  [key: string]: unknown;
}

export type SlicerUpdate =
  | { mode: "off" | "latest" }
  | { mode: "pick"; versions: { app_version: string; presets?: string }[] };

export interface Engine {
  id: string;
  slicer: SlicerName;
  version: string;
  profiles: string;
  status: "active" | "deprecated" | "retired";
  supports: { types: string[]; [key: string]: unknown };
  released_at: string | null;
  /** When this app version came out. Releases sort by it, newest first. */
  app_released_at: string | null;
  retires_at: string | null;
  /** The vendor's change notes for this release. */
  notes: string | null;
  [key: string]: unknown;
}

export interface EngineList {
  data: Engine[];
  [key: string]: unknown;
}

export interface Printer {
  name: string;
  vendor: string;
  printer_model: string | null;
  plate_types: string[] | null;
  default_process: string | null;
  default_filament: string | null;
  unsupported: string | null;
  [key: string]: unknown;
}

export interface PrinterList {
  data: Printer[];
  [key: string]: unknown;
}

export interface Process {
  name: string;
  vendor: string;
  [key: string]: unknown;
}

export interface ProcessList {
  data: Process[];
  [key: string]: unknown;
}

export interface Filament {
  name: string;
  vendor: string;
  plate_types: string[] | null;
  density: number | null;
  [key: string]: unknown;
}

export interface FilamentList {
  data: Filament[];
  [key: string]: unknown;
}

export interface PlateTypeList {
  data: string[];
  [key: string]: unknown;
}

/** A callback delivered to your `callback_url`. For slice events `data` is a Slice. */
export interface WebhookEvent<T = Slice | Record<string, unknown>> {
  event: "slice.completed" | "slice.failed" | "test" | (string & {});
  event_id: string;
  created_at: string;
  data: T;
  [key: string]: unknown;
}
