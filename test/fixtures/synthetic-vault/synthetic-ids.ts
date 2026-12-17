// Stable ids and seeded randomness shared by the synthetic vault builders.

import { createHash } from "node:crypto";
import { uuidFromDigestHex } from "../../../server/deterministic-uuid.js";

export function derivedId(...parts: string[]): string {
  return uuidFromDigestHex(createHash("sha256").update(`1667-synthetic-vault-v1\0${parts.join("\0")}`).digest("hex"));
}

export function seededRandom(seed: string): () => number {
  let state = createHash("sha256").update(seed).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
