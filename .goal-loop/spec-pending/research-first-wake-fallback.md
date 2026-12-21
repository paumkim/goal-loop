## Research-first wake fallback

A transient per-session flow read during a watcher wake now reuses the session's already-effective flow instead of selecting the static maintain fallback. Research-phase retries therefore keep their read-only research prompt, and implementation retries preserve the research-first-to-maintain fallback until a fresh manual `work` arm. Healthy per-project resolution still applies runtime overrides and config changes; invalid flow configuration still fails closed. Manual work-directive fallback behavior and the maintain-specific first-work bootstrap are unchanged.
