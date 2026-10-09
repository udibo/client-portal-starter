/**
 * The cursor `GET /api/documents` hands back with a page: where the next page
 * starts, sealed so that the person holding it can neither read nor forge it,
 * and the secret order those positions are measured in.
 *
 * @module
 */

import {
  base64urlDecode,
  base64urlEncode,
  deriveSealKey,
} from "@udibo/oauth2/crypto";

const CURSOR_LABEL = "client-portal:listing-cursor:v1";
const ORDER_LABEL = "client-portal:listing-order:v1";
const NONCE_BYTES = 12;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function boundTo(subject: string): Uint8Array<ArrayBuffer> {
  return encoder.encode(subject);
}

async function deriveOrderKey(secret: string): Promise<string> {
  const base = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    "HKDF",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: encoder.encode(ORDER_LABEL),
    },
    base,
    256,
  );
  return Array.from(
    new Uint8Array(bits),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * The listing's secret order and its sealed cursors, both derived from
 * `secret`.
 *
 * Pages run in an order keyed by {@linkcode ListingCursors.orderKey}, so where
 * a document falls says nothing about which ids exist, and a cursor holds a
 * fixed-length position in that order rather than an id. The position is
 * sealed with AES-256-GCM all the same: a page can stop at a document its
 * reader may not see. Each cursor is bound to the person it was issued to, and
 * {@linkcode ListingCursors.open} answers `null` for any cursor it did not seal
 * for that person — malformed, forged, altered, or someone else's. Changing
 * `secret` reshuffles the order and ends every cursor sealed under the old
 * one.
 */
export class ListingCursors {
  readonly #key: Promise<CryptoKey>;
  /** The hex key `data/workspace.ts` orders documents by; keep it server-side. */
  readonly orderKey: Promise<string>;

  constructor(secret: string) {
    this.#key = deriveSealKey(secret, CURSOR_LABEL);
    this.orderKey = deriveOrderKey(secret);
  }

  /** A cursor for `subject` that resumes after the position `after`. */
  async seal(subject: string, after: string): Promise<string> {
    const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
    const ciphertext = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: nonce, additionalData: boundTo(subject) },
        await this.#key,
        encoder.encode(after),
      ),
    );
    const packed = new Uint8Array(nonce.length + ciphertext.length);
    packed.set(nonce);
    packed.set(ciphertext, nonce.length);
    return base64urlEncode(packed);
  }

  /** The position `cursor` resumes after, or `null` unless it was sealed for `subject`. */
  async open(subject: string, cursor: string): Promise<string | null> {
    let packed: Uint8Array;
    try {
      packed = base64urlDecode(cursor);
    } catch {
      return null;
    }
    if (packed.length <= NONCE_BYTES) return null;
    try {
      const plaintext = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: packed.slice(0, NONCE_BYTES),
          additionalData: boundTo(subject),
        },
        await this.#key,
        packed.slice(NONCE_BYTES),
      );
      return decoder.decode(plaintext);
    } catch {
      return null;
    }
  }
}
