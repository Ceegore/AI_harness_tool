import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

export function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export async function sha256File(path: string): Promise<string> {
  return sha256(await readFile(path));
}

export function newId(): string {
  return randomUUID();
}

export function normalizeTextForHash(value: string): string {
  return value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}
