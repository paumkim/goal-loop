<!-- behavior-change: research-first-wake-fallback — Preserve the effective research-first flow and implementation fallback during transient watcher flow-resolution failures. -->

- Kept research-first retries read-only when a transient flow read fails.
- Preserved the implementation-phase maintain fallback instead of re-entering research on the next healthy resolution.
