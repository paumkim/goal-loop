/**
 * Kept pins only: negative/exhaustiveness guards, the ErrorBoundary fallback slice, and the
 * MENU_WIRING absence — the sites with no behavioral equivalent.
 *
 * A formatter unit test proves the helper is correct; this file proves the TUI has not reintroduced a
 * raw stack or the copy-pasted `error instanceof Error ? error : error` tautology at any toast/fallback
 * site (the stripped source now includes `app-helpers.ts`, where the extracted factories live), and
 * that no catch in the counted files swallows a fault silently. Negative absence is file-wide: a new
 * site bypassing the formatter has no enumerating harness, so behavioral tests (which cover known
 * sites) cannot replace it.
 *
 * Every positive title pin that used to live here is behavioral now. Injectable surfaces are
 * fault-injected where they were born: dossier actions (`dossier-goal-dir.test.tsx`), notices
 * (`notice-attention-log-errors.test.ts`), the session cache (`session-cache-ensure.test.ts`), the RPC
 * pump (`rpc-pump-setup.test.ts`), the HUD card (`tui-render-card-menu.test.tsx`), the dialog body
 * (`status-dialog-failure.test.tsx`), elsewhere (`tui-render-elsewhere.test.tsx`) and history
 * (`tui-render-history.test.tsx`). The `app.tsx`/`mount.tsx` setup closures were extracted verbatim
 * into `app-helpers.ts` factories (toaster/copier/clear/closer/openers/releaser/runner/shower,
 * work-poll/key-handlers/context-rows) and are fault-injected in `tui-app-error-factories.test.ts`;
 * the mount's own toggle/pill/menu-activate faults are covered against the real `createHudView` in
 * `tui-pill-card-coherence.test.tsx`. The former app aggregates (`toastError>=12`,
 * `userFacingError>=4`) retired with that extraction: the calls moved to the helpers (actions.ts
 * alone is ~10), and per-title behavioral tests replace the counting.
 *
 * The ErrorBoundary fallback stays a pin because no harness mounts the app root / dialog render
 * throw, and extracting its JSX for a test would be disproportionate. The MENU_WIRING absence stays
 * because an always-true wiring guard is unobservable behaviorally — every render test would pass
 * with it present, which is exactly the dead branch the absence forbids.
 *
 * Formally kept pin (residual-src-read-test-pins).
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const rawSource =
  readFileSync(new URL("../../src/tui/app.tsx", import.meta.url), "utf8") +
  readFileSync(new URL("../../src/tui/actions.ts", import.meta.url), "utf8") +
  readFileSync(new URL("../../src/tui/app-helpers.ts", import.meta.url), "utf8")
// Comments must not be able to satisfy a source-level assertion.
const source = rawSource.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

describe("src/tui.tsx user-facing error surfaces", () => {
  test("never renders an error stack to the user", () => {
    expect(source).not.toMatch(/error\.stack/)
  })

  test("never uses the tautological raw-error string expression in a toast", () => {
    expect(source).not.toMatch(/String\(error instanceof Error \? error : error\)/)
  })

  test("no failed-action toast bypasses toastError's plain-text routing", () => {
    // The one remaining "failed" safeToast is the notice-handler catch, whose body is
    // the fixed plain string "see logs" — an intentional error surface, not a raw error dump.
    expect(source).not.toMatch(/safeToast\(\{ title: "(?!goal plugin notice handler failed)[^"]*failed"/)
  })

  test("no empty catch swallows a fault silently", () => {
    expect(source).not.toContain("catch {}")
  })

  test("the ErrorBoundary fallback keeps a plain user line beside a full-error log call", () => {
    // The dialog catch that shared this test moved to `createStatusDialogShower` and is
    // fault-injected in tui-app-error-factories.test.ts; the render fallback JSX stays in
    // app.tsx (no app-root harness mounts a dialog render throw), so its slice stays pinned.
    const fallback = source.slice(source.indexOf("<ErrorBoundary"), source.indexOf("</ErrorBoundary>"))
    expect(fallback).toContain('logUiError("dialog render failed", error)')
    expect(fallback).toContain("{userFacingError(error)}")
  })
})

describe("src/tui/mount.tsx HUD surface", () => {
  const mountRaw = readFileSync(new URL("../../src/tui/mount.tsx", import.meta.url), "utf8")
  const mount = mountRaw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

  // The key-handler, work-poll, toggle/pill and menu-activation log titles are behavioral now
  // (createHudKeyHandlers/createWorkLoopPoller in tui-app-error-factories.test.ts, the real
  // createHudView faults in tui-pill-card-coherence.test.tsx); what stays is the guard that no
  // catch in the mount may swallow a fault silently anywhere in the file.
  test("no empty catch swallows a fault silently", () => {
    expect(mount).not.toContain("catch {}")
  })

  test("context rows derive straight from the goal — no always-true wiring guard", () => {
    // This mount wires copy and dossier unconditionally, so threading a constant
    // MENU_WIRING through contextRowsFor only re-checks a branch that can never be
    // false. The rows must come from the goal data alone (contextRowsForGoal is
    // unit-tested in tui-app-error-factories.test.ts; the render tests in
    // tui-render-card-menu.test.tsx pin that those rows then paint and fire). The
    // hasReason/hasDossier derivation itself moved to the helper with that test.
    expect(mount).not.toContain("MENU_WIRING")
    expect(mount).not.toContain("wiring.copy")
  })
})

describe("src/tui presentational copy/button handlers", () => {
  const strip = (raw: string) => raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

  test("HUD card catches never swallow silently and keep exactly five log sites", () => {
    const card = strip(readFileSync(new URL("../../src/tui/hud/card.tsx", import.meta.url), "utf8"))
    // The five titles (button/menu-row/copy-condition/menu-collapse/context-toggle) are
    // fault-injected in tui-render-card-menu.test.tsx; what stays here is the guard that no
    // catch in the card may swallow a host-callback fault silently.
    expect(card).not.toMatch(/catch \{\s*\}/)
    expect(card.match(/logUiError\(/g) ?? []).toHaveLength(5)
  })

  test("dialog body catches never swallow silently and keep exactly eleven log sites", () => {
    const body = strip(readFileSync(new URL("../../src/tui/dialog/status/body.tsx", import.meta.url), "utf8"))
    // The ten row titles plus the view-switch title are fault-injected in
    // status-dialog-failure.test.tsx (each asserts its log line, plus the fail ack that paints);
    // what stays here is the guard that no row catch may swallow silently, and the exhaustiveness
    // count over every log call in the file: the 10 row catches plus the view-switch.
    expect(body).not.toContain("catch {")
    expect(body.match(/logUiError\(/g) ?? []).toHaveLength(11)
  })

  test("session cache catches never swallow silently and keep exactly three log sites", () => {
    // The three titles (notice handler is in notices.ts, fault-injected in
    // notice-attention-log-errors.test.ts; snapshot ack probe and the two ensure failures are in
    // session-cache-ensure.test.ts) are behavioral now; what stays here is the guard that no
    // cache catch may swallow silently, and the exhaustiveness count over its log calls.
    const cache = strip(readFileSync(new URL("../../src/tui/session-cache.ts", import.meta.url), "utf8"))
    expect(cache).not.toContain("catch {")
    expect(cache.match(/logUiError\(/g) ?? []).toHaveLength(3)
  })

  test("rpc pump catches never swallow silently and keep exactly four log sites", () => {
    // The three handler titles and the shared pumpLog wiring into all three pumps (a dropped
    // changed/notice/tab stream is traced) are fault-injected in rpc-pump-setup.test.ts; what
    // stays here is the silent-swallow guard and the exhaustiveness count over its log calls:
    // the three handler catches plus the pumpLog sink definition.
    const pump = strip(readFileSync(new URL("../../src/tui/rpc-pump-setup.ts", import.meta.url), "utf8"))
    expect(pump).not.toContain("catch {")
    expect(pump.match(/logUiError\(/g) ?? []).toHaveLength(4)
  })

  test("history catches never swallow silently and keep exactly two log sites", () => {
    // Both titles (ledger and trail) are fault-injected in tui-render-history.test.tsx; what
    // stays here is the silent-swallow guard and the exhaustiveness count.
    const history = strip(readFileSync(new URL("../../src/tui/history/index.tsx", import.meta.url), "utf8"))
    expect(history).not.toMatch(/catch \{\s*\}/)
    expect(history.match(/logUiError\(/g) ?? []).toHaveLength(2)
  })
})
