/**
 * Docs assistant: a chat window over this static site.
 *
 * Runs on every docs page and docks to the bottom of the viewport, so the
 * conversation survives client-side navigation. Retrieval stays in the browser:
 * the corpus (every page linked from the sidebar, plus the curated Q&A in
 * qa.json) is fetched once, split by heading, and ranked with BM25. Fetched
 * chunks are cached in IndexedDB, so later pages and visits reuse what the
 * browser already downloaded. Generation is optional and pluggable: the
 * browser's built-in LanguageModel when it is available, or an
 * OpenAI-compatible endpoint the reader configures under Settings (BYOK). With
 * neither, the reply is the closest passages themselves.
 *
 * No server, no bundled key. The only network calls are same-origin docs and
 * qa.json fetches and, when the reader opts in, the endpoint they typed.
 *
 * The retrieval and text helpers are exposed on globalThis.GoalLoopAssistantCore
 * so tests can exercise them without a DOM.
 */
(function () {
  "use strict";

  // ---------- retrieval core ----------

  const STOPWORDS = new Set((
    "a an and are as at be been but by can did do does for from had has have how if in " +
    "into is it its may not of on or should so than that the then there these this to was " +
    "we were what when where which who why will with you your"
  ).split(" "));

  /** Light plural folding so "pauses" matches "pause" and "retries" matches "retry". */
  const fold = (word) => {
    if (word.length > 4 && word.endsWith("ies")) return word.slice(0, -3) + "y";
    if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
    return word;
  };

  const tokenize = (text) =>
    (String(text).toLowerCase().match(/[\p{L}\p{N}_]+/gu) || [])
      .filter((word) => word.length > 1 && !STOPWORDS.has(word))
      .map(fold);

  const buildIndex = (chunks) => {
    const documents = chunks.map((chunk) => {
      const tokens = tokenize(chunk.heading + " " + chunk.text);
      const termCounts = new Map();
      for (const token of tokens) termCounts.set(token, (termCounts.get(token) || 0) + 1);
      return { chunk, termCounts, length: tokens.length };
    });
    const documentFrequency = new Map();
    for (const document of documents) {
      for (const term of document.termCounts.keys()) {
        documentFrequency.set(term, (documentFrequency.get(term) || 0) + 1);
      }
    }
    const totalLength = documents.reduce((sum, document) => sum + document.length, 0);
    return {
      documents,
      documentFrequency,
      averageLength: documents.length ? totalLength / documents.length : 0,
      total: documents.length,
    };
  };

  /** BM25 over the chunks, one best chunk per heading, best first. */
  const search = (index, query, limit = 5) => {
    const terms = tokenize(query);
    if (!terms.length || !index.total) return [];
    const TERM_SATURATION = 1.2;
    const LENGTH_NORMALIZATION = 0.75;
    const scored = [];
    for (const document of index.documents) {
      let score = 0;
      for (const term of terms) {
        const frequency = document.termCounts.get(term) || 0;
        if (!frequency) continue;
        const matches = index.documentFrequency.get(term) || 0;
        const idf = Math.log(1 + (index.total - matches + 0.5) / (matches + 0.5));
        score += idf * (frequency * (TERM_SATURATION + 1)) /
          (frequency + TERM_SATURATION * (1 - LENGTH_NORMALIZATION + LENGTH_NORMALIZATION * document.length / (index.averageLength || 1)));
      }
      if (score > 0) scored.push({ chunk: document.chunk, score });
    }
    scored.sort((left, right) => right.score - left.score);
    const hits = [];
    const seen = new Set();
    for (const hit of scored) {
      const section = hit.chunk.page + "#" + hit.chunk.heading;
      if (seen.has(section)) continue;
      seen.add(section);
      hits.push(hit);
      if (hits.length === limit) break;
    }
    return hits;
  };

  // ---------- text helpers (pure: chunking and the answer fallbacks share them) ----------

  const CHUNK_CHARS = 900;
  const MAX_HITS = 5;

  const clean = (text) => text.replace(/\s+/g, " ").trim();

  /** Split after each run of sentence punctuation and whitespace; no character is dropped. */
  const splitSentences = (text) => {
    const source = String(text);
    const parts = [];
    let start = 0;
    for (const match of source.matchAll(/[.!?]+\s+/g)) {
      const end = match.index + match[0].length;
      parts.push(source.slice(start, end).trim());
      start = end;
    }
    parts.push(source.slice(start).trim());
    const kept = parts.filter(Boolean);
    return kept.length ? kept : [source];
  };

  /** Split one block into sentence-sized pieces so a long section stays searchable. */
  const splitLong = (text) => {
    if (text.length <= CHUNK_CHARS) return [text];
    const parts = [];
    let current = "";
    for (const sentence of splitSentences(text)) {
      if (sentence.length > CHUNK_CHARS) {
        if (current) parts.push(current);
        current = "";
        for (let at = 0; at < sentence.length; at += CHUNK_CHARS) parts.push(sentence.slice(at, at + CHUNK_CHARS));
        continue;
      }
      if (current && current.length + 1 + sentence.length > CHUNK_CHARS) {
        parts.push(current);
        current = "";
      }
      current = current ? current + " " + sentence : sentence;
    }
    if (current) parts.push(current);
    return parts;
  };

  /** The prompt shape shared by both generation backends. */
  const INSTRUCTIONS =
    "You are the goal-loop docs assistant. Answer only from the excerpts provided. " +
    "If the answer is not there, say you could not find it and name the closest page. " +
    "Keep the answer under 120 words and cite excerpts as [1], [2].";

  const buildPrompt = (question, hits) => {
    const excerpts = hits.map((hit, position) =>
      "[" + (position + 1) + "] " + hit.chunk.heading + " (" + hit.chunk.page +
      (hit.chunk.anchor ? "#" + hit.chunk.anchor : "") + ")\n" + hit.chunk.text
    ).join("\n\n");
    return INSTRUCTIONS + "\n\nExcerpts:\n" + excerpts + "\n\nQuestion: " + question;
  };

  /** The sentence of one passage that overlaps the question most; the first when none does. */
  const bestSentence = (text, terms) => {
    let best = text;
    let bestScore = -1;
    for (const sentence of splitSentences(text)) {
      const score = tokenize(sentence).filter((token) => terms.has(token)).length;
      if (score > bestScore) {
        best = sentence.trim();
        bestScore = score;
      }
    }
    return best;
  };

  const passageLines = (question, hits) => {
    const terms = new Set(tokenize(question));
    return hits.slice(0, 3)
      .map((hit) => "• " + bestSentence(hit.chunk.text, terms) + " (" + hit.chunk.heading + ")")
      .join("\n");
  };

  /** Build a citation URL only for same-origin HTTP(S) sources from Q&A or saved entries. */
  const sourceHref = (page, anchor, base) => {
    if (typeof page !== "string") return "";
    try {
      const root = new URL(base);
      const url = new URL(page + (typeof anchor === "string" && anchor ? "#" + anchor : ""), root.href);
      if (root.protocol !== "http:" && root.protocol !== "https:") return "";
      if (url.origin !== root.origin || (url.protocol !== "http:" && url.protocol !== "https:")) return "";
      return url.href;
    } catch {
      return "";
    }
  };

  // Exposed for the DOM-free tests: retrieval plus every pure text helper.
  globalThis.GoalLoopAssistantCore = {
    tokenize, buildIndex, search, splitSentences, splitLong, buildPrompt, bestSentence, passageLines, sourceHref,
  };

  // The rest needs a browser; the test file imports this for the core only.
  if (typeof document === "undefined") return;

  // ---------- corpus ----------

  /** One docs page -> heading-scoped chunks that keep their page and anchor for citations. */
  const pageChunks = (html, page) => {
    const parsed = new DOMParser().parseFromString(html, "text/html");
    const main = parsed.querySelector("main") || parsed.body;
    main.querySelectorAll("script,style,nav,aside,header,footer").forEach((element) => element.remove());
    // The assistant's own copy is not documentation.
    main.querySelector("#assistant")?.remove();
    const chunks = [];
    let heading = clean(main.querySelector("h1")?.textContent || page);
    let anchor = "";
    let pending = [];
    const flush = () => {
      const text = pending.join(" ");
      pending = [];
      if (!text) return;
      for (const part of splitLong(text)) chunks.push({ page, heading, anchor, text: part });
    };
    for (const element of main.querySelectorAll("h1,h2,h3,h4,p,li,pre,dt,dd,th,td")) {
      // A nested block is visited on its own; taking the parent too would duplicate its text.
      if (element.querySelector("p,li,pre,dt,dd,h1,h2,h3,h4")) continue;
      if (/^h[1-4]$/.test(element.tagName.toLowerCase())) {
        flush();
        heading = clean(element.textContent);
        anchor = element.closest("[id]")?.id || "";
        continue;
      }
      pending.push(clean(element.textContent));
    }
    flush();
    return chunks.filter((chunk) => chunk.text.length > 30);
  };

  const corpusPages = () =>
    [...new Set([...document.querySelectorAll("aside.side a[href]")]
      .map((link) => link.getAttribute("href").split("#")[0])
      .filter((href) => href.endsWith(".html")))];

  const fetchCorpus = async () => {
    const pages = corpusPages();
    if (!pages.length) throw new Error("no docs pages linked from the sidebar");
    const perPage = await Promise.all(pages.map(async (page) => {
      const response = await fetch(page, { headers: { accept: "text/html" } });
      if (!response.ok) throw new Error(page + ": HTTP " + response.status);
      return pageChunks(await response.text(), page);
    }));
    return perPage.flat();
  };

  // ---------- browser cache ----------

  const CACHE_DB = "goalLoopDocsAssistant";
  const CACHE_STORE = "cache";
  const CACHE_MAX_AGE = 24 * 60 * 60 * 1000;

  const openCache = () => new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const request = indexedDB.open(CACHE_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(CACHE_STORE)) request.result.createObjectStore(CACHE_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  const withStore = async (mode, run) => {
    const database = await openCache();
    try {
      return await new Promise((resolve, reject) => {
        const request = run(database.transaction(CACHE_STORE, mode).objectStore(CACHE_STORE));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally {
      database.close();
    }
  };

  const cacheGet = (key) => withStore("readonly", (store) => store.get(key));
  const cacheSet = (key, value) => withStore("readwrite", (store) => store.put(value, key));

  /** Read from IndexedDB when fresh; refresh in the background; fall back to stale data. */
  const loadCached = async (key, load, maxAge = CACHE_MAX_AGE) => {
    const cached = await cacheGet(key).catch(() => undefined);
    if (cached && Date.now() - cached.savedAt < maxAge) return cached.value;
    try {
      const loaded = await load();
      await cacheSet(key, { savedAt: Date.now(), value: loaded }).catch(() => {});
      return loaded;
    } catch (error) {
      if (cached) return cached.value;
      throw error;
    }
  };

  /** Curated Q&A synced from the docs backend into qa.json at build time. */
  const loadQaChunks = async () => {
    const response = await fetch("qa.json", { headers: { accept: "application/json" } });
    if (!response.ok) return [];
    const payload = await response.json();
    const items = Array.isArray(payload) ? payload : payload?.items;
    if (!Array.isArray(items)) return [];
    return items
      .filter((item) => item && !item.deleted_at && item.question && item.answer)
      .map((item) => ({
        page: item.source_page || "index.html",
        heading: "Q&A · " + item.question,
        anchor: "",
        text: item.question + " " + item.answer + (item.tags ? " " + item.tags : ""),
      }));
  };

  const loadChunks = async () => {
    const docs = await loadCached("corpus", fetchCorpus);
    // Q&A is optional: a missing or malformed qa.json must not disable docs search.
    const qa = await loadCached("qa", loadQaChunks, 60 * 60 * 1000).catch(() => []);
    return docs.concat(qa);
  };

  let indexPromise;
  const ensureIndex = () => {
    if (!indexPromise) {
      indexPromise = loadChunks()
        .then((chunks) => buildIndex(chunks))
        .catch((error) => {
          indexPromise = undefined;
          throw error;
        });
    }
    return indexPromise;
  };

  // ---------- generation ----------

  const SETTINGS_KEY = "goalLoopAssistantSettings";

  const readSettings = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
      return {
        endpoint: typeof saved.endpoint === "string" ? saved.endpoint : "",
        model: typeof saved.model === "string" ? saved.model : "",
        key: typeof saved.key === "string" ? saved.key : "",
      };
    } catch {
      return { endpoint: "", model: "", key: "" };
    }
  };

  const saveSettings = (settings) => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // Private mode: the settings still apply to this page, they just do not persist.
    }
  };

  let onDeviceSession;
  const askOnDevice = async (prompt) => {
    if (!onDeviceSession) onDeviceSession = await globalThis.LanguageModel.create();
    return await onDeviceSession.prompt(prompt);
  };

  const askEndpoint = async (prompt, settings) => {
    const response = await fetch(settings.endpoint.replace(/\/+$/, "") + "/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + settings.key },
      body: JSON.stringify({
        model: settings.model,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.2,
      }),
    });
    if (!response.ok) throw new Error(response.status + " " + response.statusText);
    const payload = await response.json();
    const answer = payload?.choices?.[0]?.message?.content;
    if (typeof answer !== "string" || !answer.trim()) throw new Error("empty response");
    return answer.trim();
  };

  const generateAnswer = async (question, hits) => {
    const settings = readSettings();
    if (settings.endpoint && settings.model && settings.key) {
      try {
        return await askEndpoint(buildPrompt(question, hits), settings);
      } catch (error) {
        return "The endpoint failed (" + error.message + "). Closest passages:\n\n" + passageLines(question, hits);
      }
    }
    if (typeof globalThis.LanguageModel !== "undefined") {
      try {
        if (await globalThis.LanguageModel.availability() === "available") {
          return await askOnDevice(buildPrompt(question, hits));
        }
      } catch {
        // On-device AI is optional; fall through to the passages.
      }
    }
    return "No model is configured, so here are the closest passages from the docs:\n\n" + passageLines(question, hits);
  };

  // ---------- chat window ----------

  const LOG_KEY = "goalLoopAssistantLog";
  const MAX_LOG_ENTRIES = 40;

  const SHELL = [
    '<div class="chat-dock">',
    '<div class="chat">',
    '<div class="chat-log" id="chat-log" role="log" aria-live="polite" aria-label="Assistant conversation"></div>',
    '<form class="chat-form" id="chat-form">',
    '<label class="visually-hidden" for="chat-input">Your question</label>',
    '<textarea id="chat-input" rows="2" placeholder="Ask about /goal, work, stop, config, the coordinator…" autocomplete="off"></textarea>',
    '<button id="chat-send" type="submit">Send</button>',
    '</form>',
    '<details class="chat-settings">',
    '<summary>Settings · <span id="chat-status">search only</span></summary>',
    '<div class="chat-settings-body">',
    '<label>Endpoint <input id="chat-endpoint" type="url" placeholder="https://api.openai.com/v1" autocomplete="off"></label>',
    '<label>Model <input id="chat-model" type="text" placeholder="gpt-4o-mini" autocomplete="off"></label>',
    '<label>API key <input id="chat-key" type="password" placeholder="sk-…" autocomplete="off"></label>',
    '<p class="chat-note">The key stays in this browser (localStorage) and is sent only to the endpoint you set. Nothing is bundled with this site.</p>',
    '<div class="chat-actions"><button id="chat-save" type="button">Save</button><button id="chat-clear" type="button">Clear settings</button><button id="chat-reset" type="button">Clear chat</button></div>',
    '</div>',
    '</details>',
    '</div>',
    '</div>',
  ].join("");

  const byId = (id) => document.getElementById(id);

  if (!byId("assistant")) {
    const section = document.createElement("section");
    section.id = "assistant";
    section.setAttribute("aria-label", "Docs assistant");
    section.innerHTML = SHELL;
    document.body.appendChild(section);
  }

  const log = byId("chat-log");
  const form = byId("chat-form");
  const input = byId("chat-input");
  const send = byId("chat-send");
  const status = byId("chat-status");
  const endpointInput = byId("chat-endpoint");
  const modelInput = byId("chat-model");
  const keyInput = byId("chat-key");
  const saveButton = byId("chat-save");
  const clearButton = byId("chat-clear");
  const resetButton = byId("chat-reset");

  /** @type {{role: string, text: string, sources: {page: string, heading: string, anchor: string}[], pending?: boolean}[]} */
  let entries = [];

  const readLog = () => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(LOG_KEY) || "[]");
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  };

  const saveLog = () => {
    try {
      sessionStorage.setItem(LOG_KEY, JSON.stringify(entries.slice(-MAX_LOG_ENTRIES)));
    } catch {
      // Private mode: the conversation still lives in this page's memory.
    }
  };

  const renderSources = (message, sources) => {
    if (!sources || !sources.length) return;
    const box = document.createElement("div");
    box.className = "msg-sources";
    let hasLinks = false;
    for (const source of sources) {
      const href = sourceHref(source.page, source.anchor, location.href);
      if (!href) continue;
      const link = document.createElement("a");
      link.href = href;
      link.textContent = source.heading;
      box.appendChild(link);
      hasLinks = true;
    }
    if (hasLinks) message.appendChild(box);
  };

  const renderEntry = (entry) => {
    const message = document.createElement("article");
    message.className = "msg " + entry.role;
    const body = document.createElement("div");
    body.className = "msg-text";
    body.textContent = entry.pending ? entry.text + " (interrupted)" : entry.text;
    message.appendChild(body);
    // Saved entries carry their sources; render them here too, or a reload loses every citation.
    renderSources(message, entry.sources);
    log.appendChild(message);
    return { message, body };
  };

  const appendEntry = (role, text, options = {}) => {
    const entry = { role, text, sources: [], pending: Boolean(options.pending) };
    entries.push(entry);
    const rendered = renderEntry(entry);
    saveLog();
    log.scrollTop = log.scrollHeight;
    return { entry, ...rendered };
  };

  const updateEntry = (handle, text) => {
    handle.entry.text = text;
    handle.entry.pending = false;
    handle.body.textContent = text;
    saveLog();
    log.scrollTop = log.scrollHeight;
  };

  let busy = false;

  const respond = async (question) => {
    const trimmed = question.trim();
    if (!trimmed || busy) return;
    busy = true;
    send.disabled = true;
    appendEntry("user", trimmed);
    const reply = appendEntry("assistant", "Reading the docs…", { pending: true });
    try {
      const hits = search(await ensureIndex(), trimmed, MAX_HITS);
      if (!hits.length) {
        updateEntry(reply, "I could not find that in the docs. Try other words, or browse the sections in the sidebar.");
        return;
      }
      updateEntry(reply, "Thinking…");
      reply.entry.sources = hits.map((hit) => ({ page: hit.chunk.page, heading: hit.chunk.heading, anchor: hit.chunk.anchor }));
      updateEntry(reply, await generateAnswer(trimmed, hits));
      renderSources(reply.message, reply.entry.sources);
      saveLog();
    } catch (error) {
      updateEntry(reply, "The assistant could not answer: " +
        (error instanceof Error ? error.message : String(error)));
    } finally {
      busy = false;
      send.disabled = false;
      log.scrollTop = log.scrollHeight;
    }
  };

  const renderSettings = () => {
    const settings = readSettings();
    endpointInput.value = settings.endpoint;
    modelInput.value = settings.model;
    keyInput.value = settings.key;
    status.textContent = settings.model && settings.key
      ? "model: " + settings.model
      : typeof globalThis.LanguageModel !== "undefined"
        ? "on-device AI, when available"
        : "search only";
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy) return;
    const question = input.value;
    input.value = "";
    void respond(question);
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  saveButton.addEventListener("click", () => {
    saveSettings({
      endpoint: endpointInput.value.trim(),
      model: modelInput.value.trim(),
      key: keyInput.value.trim(),
    });
    renderSettings();
  });

  clearButton.addEventListener("click", () => {
    saveSettings({ endpoint: "", model: "", key: "" });
    renderSettings();
  });

  resetButton.addEventListener("click", () => {
    entries = [];
    try {
      sessionStorage.removeItem(LOG_KEY);
    } catch {
      // nothing to clear in private mode
    }
    log.replaceChildren();
    appendEntry("assistant", "Ask me about /goal, the work loop (work, stop, /reset-context), configuration, the coordinator or the runtime. I read this site's docs and answer from them.");
  });

  renderSettings();

  entries = readLog();
  if (entries.length) {
    for (const entry of entries) renderEntry(entry);
    log.scrollTop = log.scrollHeight;
  } else {
    appendEntry("assistant", "Ask me about /goal, the work loop (work, stop, /reset-context), configuration, the coordinator or the runtime. I read this site's docs and answer from them.");
  }
})();
