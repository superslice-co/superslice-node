import { createHmac, timingSafeEqual } from "node:crypto";
import { SignatureVerificationError } from "./errors.js";
import type { WebhookEvent } from "./types.js";

export interface VerifyOptions {
  /** How far the signature timestamp may be from now. Default 300. */
  toleranceSeconds?: number;
}

export class Webhooks {
  /**
   * Check the Superslice-Signature header against the raw request body and return the parsed event.
   * Pass the exact bytes you received, before any JSON parsing. Throws SignatureVerificationError.
   */
  verify<T = WebhookEvent>(
    secret: string,
    signatureHeader: string | null | undefined,
    rawBody: string | Uint8Array,
    options: VerifyOptions = {},
  ): T {
    const tolerance = options.toleranceSeconds ?? 300;
    let t: number | null = null;
    const signatures: string[] = [];
    for (const part of (signatureHeader ?? "").split(",")) {
      const [key, value] = part.trim().split("=", 2);
      if (key === "t" && /^\d+$/.test(value ?? "")) t = Number(value);
      if (key === "v1" && value) signatures.push(value);
    }
    if (t === null || signatures.length === 0) {
      throw new SignatureVerificationError("Missing or malformed Superslice-Signature header");
    }
    if (Math.abs(Math.floor(Date.now() / 1000) - t) > tolerance) {
      throw new SignatureVerificationError("Signature timestamp is outside the tolerance");
    }
    const expected = Buffer.from(createHmac("sha256", secret).update(`${t}.`).update(rawBody).digest("hex"));
    const ok = signatures.some((s) => {
      const given = Buffer.from(s);
      return given.length === expected.length && timingSafeEqual(given, expected);
    });
    if (!ok) throw new SignatureVerificationError("No signature matches the payload");
    return JSON.parse(typeof rawBody === "string" ? rawBody : Buffer.from(rawBody).toString("utf8")) as T;
  }

  /** Same as verify. */
  unwrap<T = WebhookEvent>(
    secret: string,
    signatureHeader: string | null | undefined,
    rawBody: string | Uint8Array,
    options: VerifyOptions = {},
  ): T {
    return this.verify<T>(secret, signatureHeader, rawBody, options);
  }
}
