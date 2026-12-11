#!/usr/bin/env node
/**
 * Pull the curated Q&A from the InfinityFree MySQL API into docs/qa.json.
 *
 * Free hosting serves an AES JavaScript challenge before every request, so
 * this solves it once, reuses the __test cookie, then pages through the
 * read-only sync endpoint. The assistant reads qa.json same-origin and merges
 * it into its BM25 index.
 *
 * Runs in the Pages workflow before the artifact upload. On any failure it
 * warns and exits 0, keeping the committed qa.json so the docs deploy still
 * succeeds. QA_API_ORIGIN overrides the backend URL.
 */
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
export const OUTPUT = join(ROOT, "docs", "qa.json");
export const QA_API_ORIGIN = process.env.QA_API_ORIGIN || "http://goal-loop.infinityfree.me";
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";
const PAGE_SIZE = 100;
const MAX_PAGES = 100;

/**
 * Run the host's challenge script against its own aes.js and return the
 * `__test` cookie. Pure: no network, no browser cookie store.
 */
export const cookieFromChallenge = (html, aes) => {
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1])
    .join("\n");
  let cookie = "";
  const sandbox = {
    document: {
      set cookie(value) { cookie = value; },
      get cookie() { return cookie; },
    },
    location: {
      set href(value) { void value; },
      get href() { return ""; },
    },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(aes, sandbox);
  vm.runInContext(inline, sandbox);
  return cookie.split(";")[0];
};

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
  const challenge = await fetchText(`${QA_API_ORIGIN}/api/ping.php`);
  if (!challenge.includes("aes.js")) throw new Error("no challenge on the ping page");
  const aes = await fetchText(`${QA_API_ORIGIN}/aes.js`);
  const cookie = cookieFromChallenge(challenge, aes);
  if (!cookie.startsWith("__test=")) throw new Error("challenge did not yield a cookie");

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
