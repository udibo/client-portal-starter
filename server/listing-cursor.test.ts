import { hkdfSync } from "node:crypto";

import { describe, expect, it } from "vitest";

import { base64urlEncode, deriveSealKey } from "@udibo/oauth2/crypto";

import { ListingCursors } from "./listing-cursor.ts";

const SECRET = "a-listing-cursor-secret-of-32-bytes-or-more";
const POSITION = "a".repeat(64);

function hkdfHex(secret: string, label: string): string {
  return Buffer.from(hkdfSync("sha256", secret, new Uint8Array(0), label, 32)).toString("hex");
}

describe("ListingCursors", () => {
  const cursors = new ListingCursors(SECRET);

  it("orders by a key derived from the secret under its own label", async () => {
    const orderKey = await cursors.orderKey;
    expect(orderKey).toMatch(/^[0-9a-f]{64}$/);
    expect(orderKey).toBe(hkdfHex(SECRET, "client-portal:listing-order:v1"));
    expect(await new ListingCursors(`${SECRET}-rotated`).orderKey).not.toBe(orderKey);
  });

  it("opens a cursor for the person it was sealed for, at the position it holds", async () => {
    const cursor = await cursors.seal("ada", POSITION);
    expect(await cursors.open("ada", cursor)).toBe(POSITION);
  });

  it("resumes a position sealed under the version-one cursor label", async () => {
    const encoder = new TextEncoder();
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveSealKey(SECRET, "client-portal:listing-cursor:v1");
    const encrypted = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: encoder.encode("ada") },
      key,
      encoder.encode(POSITION),
    );
    const saved = base64urlEncode(Buffer.concat([nonce, new Uint8Array(encrypted)]));
    expect(await cursors.open("ada", saved)).toBe(POSITION);
  });

  it("keeps the position out of the cursor, and seals the same position differently each time", async () => {
    const first = await cursors.seal("ada", POSITION);
    const second = await cursors.seal("ada", POSITION);
    expect(first).not.toBe(second);
    expect(first.length).toBe(second.length);
    expect(Buffer.from(first, "base64url").toString("latin1")).not.toContain(POSITION);
  });

  it("refuses a cursor sealed for another person", async () => {
    const cursor = await cursors.seal("carol", POSITION);
    expect(await cursors.open("dan", cursor)).toBeNull();
  });

  it("refuses a cursor sealed under another secret", async () => {
    const cursor = await new ListingCursors(`${SECRET}-rotated`).seal("ada", POSITION);
    expect(await cursors.open("ada", cursor)).toBeNull();
  });

  it("refuses an empty, malformed, truncated or altered cursor", async () => {
    const cursor = await cursors.seal("ada", POSITION);
    const altered = cursor.slice(0, 16) + (cursor[16] === "A" ? "B" : "A") + cursor.slice(17);
    expect(
      await Promise.all(
        ["", "not a cursor!", cursor.slice(0, 16), altered].map((candidate) =>
          cursors.open("ada", candidate),
        ),
      ),
    ).toEqual([null, null, null, null]);
  });
});
