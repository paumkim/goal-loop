/** Small shared helpers for provider parsers: tolerant JSONL splitting and record narrowing. */
import { safeHead } from "../text.ts";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parse JSONL stdout line by line, skipping blank lines. One malformed line throws: a changed wire shape must not read as empty output. */
export function parseJsonLines(stdout: string, providerId: string): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(`${providerId} output line was not JSON: ${safeHead(trimmed, 160)}`);
    }
    if (!isRecord(parsed)) throw new Error(`${providerId} output line was not a JSON object: ${safeHead(trimmed, 160)}`);
    records.push(parsed);
  }
  return records;
}

export function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}
