#!/usr/bin/env node
/**
 * Pull the curated Q&A from the InfinityFree MySQL API into docs/qa.json.
 *
 * The read-only sync endpoint uses a caller-provisioned __test cookie. Remote
 * challenge HTML and JavaScript are data only; this script never executes them.
 * The assistant reads qa.json same-origin and merges it into its BM25 index.
 *
 * Runs in the Pages workflow before the artifact upload. On any failure it
 * warns and exits 0, keeping the committed qa.json so the docs deploy still
 * succeeds. QA_API_ORIGIN overrides the backend URL; QA_COOKIE supplies the
 * __test cookie without downloading or running a challenge.
 */
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
export const OUTPUT = join(ROOT, "docs", "qa.json");
export const QA_API_ORIGIN = process.env.QA_API_ORIGIN || "https://goal-loop.infinityfree.me";
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";
const PAGE_SIZE = 100;
const MAX_PAGES = 100;

/** Dedupe by id (last row wins), drop tombstones and non-published rows. */
export const mergePages = (rows) => {
  const byId = new Map();
  for (const row of rows) {
    if (row && typeof row.id === "number") byId.set(row.id, row);
  }
  return [...byId.values()]
    .filter((row) => !row.deleted_at && row.status === "published")
    .map((row) => ({
      id: row.id,
      question: row.question,
      answer: row.answer,
      tags: row.tags,
      source_page: row.source_page,
      updated_epoch: row.updated_epoch,
    }))
    .sort((left, right) => left.id - right.id);
};

const fetchText = async (url, headers) => {
  const response = await fetch(url, { headers: { "user-agent": USER_AGENT, ...headers } });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return await response.text();
};

const collectQa = async (origin, cookie) => {
  const rows = [];
  let cursor = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url = `${origin}/api/qa.php?since=${cursor}&limit=${PAGE_SIZE}`;
    const payload = JSON.parse(await fetchText(url, { cookie, accept: "application/json" }));
    if (!Array.isArray(payload.items)) throw new Error("unexpected qa response");
    rows.push(...payload.items);
    if (payload.items.length < PAGE_SIZE) break;
    const next = Number(payload.cursor);
    if (!Number.isFinite(next) || next <= cursor) break;
    cursor = next;
  }
  return rows;
};

const main = async () => {
  const cookie = (process.env.QA_COOKIE || "").split(";")[0];
  if (!cookie.startsWith("__test=")) {
    throw new Error("QA_COOKIE must contain the __test cookie; remote challenge scripts are not executed");
  }

  const items = mergePages(await collectQa(QA_API_ORIGIN, cookie));
  const payload = {
    generated_at: new Date().toISOString(),
    origin: QA_API_ORIGIN,
    items,
  };
  await writeFile(OUTPUT, JSON.stringify(payload, null, 2) + "\n");
  console.log(`docs-qa-sync: ${items.length} entries -> ${OUTPUT}`);
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    console.log("usage: node script/docs-qa-sync.mjs");
  } else if (argv.length > 0) {
    // Argv shape errors fail loud before any network sync; the exit-0 warn-and-keep
    // below stays reserved for runtime fetch failures, per the header contract.
    console.error("usage: node script/docs-qa-sync.mjs");
    process.exitCode = 2;
  } else {
    main().catch((error) => {
      console.warn(`docs-qa-sync: skipped (${error.message}); keeping the committed qa.json`);
      process.exit(0);
    });
  }
}
