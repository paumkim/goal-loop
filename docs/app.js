/**
 * Shared docs-site behavior: theme toggle, copy buttons, tabs, and client-side
 * navigation. Navigation swaps <main>, the page toc and the footer, and leaves
 * the assistant dock alone, so a chat (and an in-flight answer) survives moving
 * between pages.
 */
(function () {
  "use strict";

  const enhance = (root) => {
    root.querySelectorAll("pre").forEach((pre) => {
      if (pre.querySelector(".copybtn")) return;
      const button = document.createElement("button");
      button.className = "copybtn";
      button.textContent = "copy";
      button.setAttribute("aria-label", "Copy code");
      button.addEventListener("click", () => {
        const code = pre.querySelector("code");
        if (!code) return;
        const text = code.innerText;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(() => {
            button.textContent = "copied";
            setTimeout(() => { button.textContent = "copy"; }, 1200);
          }).catch(() => fallback());
        } else fallback();
        function fallback() {
          const range = document.createRange();
          range.selectNode(code);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          try {
            document.execCommand("copy");
            button.textContent = "copied";
            setTimeout(() => { button.textContent = "copy"; }, 1200);
          } catch {
            // Clipboard access is optional.
          }
          selection.removeAllRanges();
        }
      });
      pre.appendChild(button);
    });

    root.querySelectorAll("[data-tabs]").forEach((tabs) => {
      const buttons = tabs.querySelectorAll("[role=tab]");
      const panels = tabs.querySelectorAll("[role=tabpanel]");
      const show = (index) => {
        buttons.forEach((button, at) => {
          button.setAttribute("aria-selected", at === index ? "true" : "false");
          button.style.textDecoration = at === index ? "underline" : "none";
        });
        panels.forEach((panel, at) => { panel.hidden = at !== index; });
      };
      buttons.forEach((button, index) => button.addEventListener("click", () => show(index)));
      show(0);
    });
  };

  const currentPage = () => location.pathname.endsWith("/")
    ? "index.html"
    : location.pathname.split("/").pop() || "index.html";

  const markCurrent = () => {
    const page = currentPage();
    document.querySelectorAll("aside.side a").forEach((link) => {
      if (link.getAttribute("href") === page) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
  };

  const setupTheme = () => {
    const button = document.getElementById("themebtn");
    if (!button) return;
    const current = () => document.documentElement.dataset.theme === "light" ? "light" : "dark";
    const sync = () => { button.textContent = "Theme: " + current(); };
    sync();
    button.addEventListener("click", () => {
      const next = current() === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem("theme", next); } catch { /* private mode */ }
      sync();
    });
  };

  // ---------- client-side navigation ----------

  const isDocsPage = (url) =>
    url.origin === location.origin &&
    (url.pathname.endsWith(".html") || url.pathname.endsWith("/"));

  let navigation = 0;

  const navigate = async (target, push) => {
    const url = new URL(target, location.href);
    const run = ++navigation;
    try {
      const response = await fetch(url.href, {
        headers: { accept: "text/html" },
        credentials: "same-origin",
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const html = await response.text();
      if (run !== navigation) return;
      const parsed = new DOMParser().parseFromString(html, "text/html");
      if (!parsed.querySelector("main")) throw new Error("not a docs page");

      const replace = (selector, fallbackParent) => {
        const current = document.querySelector(selector);
        const next = parsed.querySelector(selector);
        if (current && next) current.replaceWith(document.importNode(next, true));
        else if (current && !next) current.remove();
        else if (!current && next && fallbackParent) fallbackParent.appendChild(document.importNode(next, true));
      };

      replace("main");
      replace("aside.toc", document.querySelector(".layout"));
      replace("footer.foot", document.body);
      document.title = parsed.title;
      if (push) history.pushState({}, "", url.href);
      markCurrent();
      enhance(document.querySelector("main") || document);
      if (url.hash) {
        const target = document.getElementById(decodeURIComponent(url.hash.slice(1)));
        target?.scrollIntoView();
      } else {
        window.scrollTo(0, 0);
      }
    } catch {
      location.href = url.href;
    }
  };

  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target.closest("a");
    if (!anchor || anchor.target || anchor.hasAttribute("download")) return;
    const url = new URL(anchor.href, location.href);
    if (!isDocsPage(url)) return;
    // Same-page anchors are the browser's job.
    if (url.hash && url.pathname === location.pathname) return;
    event.preventDefault();
    void navigate(url.href, true);
  });

  window.addEventListener("popstate", () => void navigate(location.href, false));

  document.addEventListener("DOMContentLoaded", () => {
    setupTheme();
    markCurrent();
    enhance(document);
  });
})();
