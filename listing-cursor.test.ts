import { assertEquals, assertFalse, assertMatch } from "@std/assert";
import { describe, it } from "@std/testing/bdd";

import { ListingCursors } from "./listing-cursor.ts";

const SECRET = "a-listing-cursor-secret-of-32-bytes-or-more";
const POSITION = "a".repeat(64);

async function hkdfHex(secret: string, label: string): Promise<string> {
  const encoder = new TextEncoder();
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
      info: encoder.encode(label),
    },
    base,
    256,
  );
  return Array.from(
    new Uint8Array(bits),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

describe("ListingCursors", () => {
  const cursors = new ListingCursors(SECRET);

  it("orders by a key derived from the secret under its own label", async () => {
    const orderKey = await cursors.orderKey;
    assertMatch(orderKey, /^[0-9a-f]{64}$/);
    assertEquals(
      orderKey,
      await hkdfHex(SECRET, "client-portal:listing-order:v1"),
    );
    assertFalse(
      orderKey === await new ListingCursors(`${SECRET}-rotated`).orderKey,
      "another secret orders the listing differently",
    );
  });

  it("opens a cursor for the person it was sealed for, at the position it holds", async () => {
    const cursor = await cursors.seal("ada", POSITION);
    assertEquals(await cursors.open("ada", cursor), POSITION);
  });

  it("keeps the position out of the cursor, and seals the same position differently each time", async () => {
    const first = await cursors.seal("ada", POSITION);
    const second = await cursors.seal("ada", POSITION);
    assertFalse(first === second);
    const bytes = Uint8Array.from(
      atob(first.replace(/-/g, "+").replace(/_/g, "/")),
      (character) => character.charCodeAt(0),
    );
    assertFalse(new TextDecoder().decode(bytes).includes(POSITION));
  });

  it("refuses a cursor sealed for another person", async () => {
    const cursor = await cursors.seal("carol", POSITION);
    assertEquals(await cursors.open("dan", cursor), null);
  });

  it("refuses a cursor sealed under another secret", async () => {
    const other = new ListingCursors(`${SECRET}-rotated`);
    const cursor = await other.seal("ada", POSITION);
    assertEquals(await cursors.open("ada", cursor), null);
  });

  it("refuses an empty, malformed, truncated or altered cursor", async () => {
    const cursor = await cursors.seal("ada", POSITION);
    const altered = cursor.slice(0, 16) + (cursor[16] === "A" ? "B" : "A") +
      cursor.slice(17);
    const refused = await Promise.all(
      ["", "not a cursor!", cursor.slice(0, 16), altered].map(
        (candidate) => cursors.open("ada", candidate),
      ),
    );
    assertEquals(refused, [null, null, null, null]);
  });
});
