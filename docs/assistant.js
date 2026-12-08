/**
 * Docs assistant: a chat window over this static site.
 *
 * Retrieval runs entirely in the browser: every page linked from the sidebar is
 * fetched once, split by heading into chunks, and ranked with BM25. Generation
 * is optional and pluggable: the browser's built-in LanguageModel when it is
 * available, or an OpenAI-compatible endpoint the reader configures under
 * Settings (BYOK). With neither, the reply is the closest passages themselves.
 *
 * No server, no bundled key. The only network calls are same-origin page
 * fetches and, when the reader opts in, the endpoint they typed.
 *
 * The ranking core is exposed on globalThis.GoalLoopAssistantCore so
 * test/docs/assistant.test.ts can exercise it without a DOM.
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

  globalThis.GoalLoopAssistantCore = { tokenize, buildIndex, search };

  // The rest needs a browser; the test file imports this for the core only.
  if (typeof document === "undefined") return;

  // ---------- corpus ----------

  const CHUNK_CHARS = 900;
  const MAX_HITS = 5;

  const clean = (text) => text.replace(/\s+/g, " ").trim();

  const splitSentences = (text) => text.match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g) || [text];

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

  const loadCorpus = async () => {
    const pages = corpusPages();
    if (!pages.length) throw new Error("no docs pages linked from the sidebar");
    const perPage = await Promise.all(pages.map(async (page) => {
      const response = await fetch(page, { headers: { accept: "text/html" } });
      if (!response.ok) throw new Error(page + ": HTTP " + response.status);
      return pageChunks(await response.text(), page);
    }));
    return perPage.flat();
  };

  let indexPromise;
  const ensureIndex = () => {
    if (!indexPromise) {
      indexPromise = loadCorpus()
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

  const byId = (id) => document.getElementById(id);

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

  const appendMessage = (role, text) => {
    const message = document.createElement("article");
    message.className = "msg " + role;
    const body = document.createElement("div");
    body.className = "msg-text";
    body.textContent = text;
    message.appendChild(body);
    log.appendChild(message);
    log.scrollTop = log.scrollHeight;
    return { message, body };
  };

  const appendSources = (message, hits) => {
    if (!hits.length) return;
    const sources = document.createElement("div");
    sources.className = "msg-sources";
    for (const hit of hits) {
      const link = document.createElement("a");
      link.href = hit.chunk.page + (hit.chunk.anchor ? "#" + hit.chunk.anchor : "");
      link.textContent = hit.chunk.heading;
      sources.appendChild(link);
    }
    message.appendChild(sources);
  };

  let busy = false;

  const respond = async (question) => {
    const trimmed = question.trim();
    if (!trimmed || busy) return;
    busy = true;
    send.disabled = true;
    appendMessage("user", trimmed);
    const reply = appendMessage("assistant", "Reading the docs…");
    try {
      const hits = search(await ensureIndex(), trimmed, MAX_HITS);
      if (!hits.length) {
        reply.body.textContent = "I could not find that in the docs. Try other words, or browse the sections in the sidebar.";
        return;
      }
      reply.body.textContent = "Thinking…";
      reply.body.textContent = await generateAnswer(trimmed, hits);
      appendSources(reply.message, hits);
    } catch (error) {
      reply.body.textContent = "The assistant could not answer: " +
        (error instanceof Error ? error.message : String(error));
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

  renderSettings();
  appendMessage("assistant", "Ask me about /goal, /loop, configuration, the coordinator or the runtime. I read this site's docs and answer from them.");
})();
