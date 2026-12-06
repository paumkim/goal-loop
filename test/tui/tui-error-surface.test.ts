/**
 * Kept pins only: negative/exhaustiveness guards plus app/mount setup-closure sites pending extraction.
 * A formatter unit test proves the helper is correct; this file proves the TUI has not reintroduced a
 * raw stack or the copy-pasted `error instanceof Error ? error : error` tautology at any toast/fallback
 * site, and that the setup closures in `app.tsx`/`mount.tsx` (toaster/copier/clear/closer/openers/
 * releaser/work-poll/key-handlers/ErrorBoundary — extraction is a next lease) still log their faults.
 *
 * Injectable-surface error logging is behavioral via fault-injection tests, which replaced the positive
 * title pins that used to live here: dossier actions (`dossier-goal-dir.test.tsx`), notices
 * (`notice-attention-log-errors.test.ts`), the session cache (`session-cache-ensure.test.ts`), the RPC
 * pump (`rpc-pump-setup.test.ts`), the HUD card (`tui-render-card-menu.test.tsx`), the dialog body
 * (`status-dialog-failure.test.tsx`), elsewhere (`tui-render-elsewhere.test.tsx`) and history
 * (`tui-render-history.test.tsx`) — each faults a real callback and asserts the exact log title.
 *
 * Formally kept pin (residual-src-read-test-pins).
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const rawSource =
  readFileSync(new URL("../../src/tui/app.tsx", import.meta.url), "utf8") +
  readFileSync(new URL("../../src/tui/actions.ts", import.meta.url), "utf8")
// Comments must not be able to satisfy a source-level assertion.
const source = rawSource.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

describe("src/tui.tsx user-facing error surfaces", () => {
  test("never renders an error stack to the user", () => {
    expect(source).not.toMatch(/error\.stack/)
  })

  test("never uses the tautological raw-error string expression in a toast", () => {
    expect(source).not.toMatch(/String\(error instanceof Error \? error : error\)/)
  })

  test("routes every failed-action toast and both stack sites through the shared formatter", () => {
    expect(source).toContain('from "./error.ts"')
    // 12 action toasts go through toastError; the dialog catch and the render fallback call the
    // formatter directly (one call is inside toastError itself, one in a doc comment).
    const toastCalls = source.match(/toastError\(/g)?.length ?? 0
    expect(toastCalls).toBeGreaterThanOrEqual(12)
    const formatterCalls = source.match(/userFacingError\(/g)?.length ?? 0
    expect(formatterCalls).toBeGreaterThanOrEqual(4)
    // The toastError helper is the one site not covered by an individual toast assertion.
    // Pin its body directly: losing the formatter in either ternary arm must not slip through
    // the aggregate count (which has one call of slack).
    const start = source.indexOf("const toastError =")
    const toastError = source.slice(start, source.indexOf("\n    }\n", start))
    expect(toastError).toContain("logUiError(title, error)")
    expect(toastError).toMatch(/detail \? `\$\{detail\}: \$\{userFacingError\(error\)\}` : userFacingError\(error\)/)
  })

  test("logs the full error where stacks used to be shown to the user", () => {
    // The dialog catch and the ErrorBoundary fallback must keep the stack in the host log even though
    // the user only sees the plain line. One shared logger keeps that contract in one place.
    expect(source).toContain("logUiError(")
  })

  test("every individual failed-action path is routed, not just counted in aggregate", () => {
    // Copy and clear are app.tsx setup-closure sites pending extraction (next lease), so their
    // titles stay pinned here. The dossier titles (export/verify/reach/sign/attest/review/seal/index)
    // moved to `createDossierActions` in actions.ts and are fault-injected behaviorally in
    // dossier-goal-dir.test.tsx — every actions.ts site, attest's three included.
    const titles = [
      "copy failed",
      "clear failed",
    ]
    for (const title of titles) {
      expect(source, `${title} is still a raw safeToast`).toMatch(new RegExp(`toastError\\("${title}", error`))
    }
    // The one remaining "failed" safeToast is the notice-handler catch, whose body is
    // the fixed plain string "see logs" — an intentional error surface, not a raw error dump.
    expect(source).not.toMatch(/safeToast\(\{ title: "(?!goal plugin notice handler failed)[^"]*failed"/)
  })

  test("no empty catch swallows a fault silently", () => {
    expect(source).not.toContain("catch {}")
    // releaseCompletion (dead signal cleanup) and runDossierAction (palette lookup):
    // the swallow stays, the fault still reaches the host log.
    expect(source).toContain('logUiError("hud completion release failed", error)')
    expect(source).toContain('logUiError("dossier action failed", error)')
  })

  test("host-chrome navigation faults reach the host log (transcript click/chord, tab open)", () => {
    // router.navigate (dialog affordance + digit chord) and tabs.open can only fail silently:
    // there is no in-modal ack for a navigation that never happened, so the click/chord/tab
    // must leave a host-log line instead of reading as a dead control.
    expect(source).toContain('logUiError("view transcript failed", error)')
    expect(source).toContain('logUiError("open transcript failed", error)')
    expect(source).toContain('logUiError("open tab failed", error)')
  })

  test("dialog close and clear-confirmation faults reach the host log", () => {
    // dialog.clear() and dialog.confirm() stay best-effort/fail-closed — flags reset, nothing
    // cleared — but a click that does nothing and leaves no line reads as a dead control.
    expect(source).toContain('logUiError("close status dialog failed", error)')
    expect(source.match(/logUiError\("clear confirmation failed", error\)/g) ?? []).toHaveLength(2)
  })

  test("opening the dashboard logs a fault from the entries read", () => {
    // showStatusDialog logs and toasts its own faults; the entries() read in openDashboard
    // runs before it, so a dead signal there must not swallow the click without a line.
    expect(source).toContain('logUiError("open dashboard failed", error)')
  })

  test("the two stack sites keep a plain user line beside a full-error log call", () => {
    const dialogCatch = source.slice(source.indexOf('showStatusDialogInner(sessionID, fallback)'), source.indexOf("const showStatusDialogInner"))
    expect(dialogCatch).toContain("logUiError(\"status dialog failed\", error)")
    expect(dialogCatch).toContain("userFacingError(error)")

    const fallback = source.slice(source.indexOf("<ErrorBoundary"), source.indexOf("</ErrorBoundary>"))
    expect(fallback).toContain("logUiError(\"dialog render failed\", error)")
    expect(fallback).toContain("{userFacingError(error)}")
  })
})

describe("src/tui/mount.tsx HUD keymap handlers", () => {
  const mountRaw = readFileSync(new URL("../../src/tui/mount.tsx", import.meta.url), "utf8")
  const mount = mountRaw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

  test("keymap runs log a fault instead of swallowing it silently", () => {
    const layer = mount.slice(mount.indexOf("const registerLayers"))
    expect(layer).not.toContain("catch {}")
    // dismiss + menu-up + menu-down: a dead signal or bad transition leaves a host-log line.
    expect(layer.match(/logUiError\("hud key handler failed", error\)/g) ?? []).toHaveLength(3)
  })

  test("menu activation logs a fault instead of swallowing it silently", () => {
    const activate = mount.slice(mount.indexOf("const activateContextMenu"), mount.indexOf("const render ="))
    expect(activate).toContain('logUiError("hud menu activation failed", error)')
  })

  test("toggle and pill mouse-up log faults instead of swallowing them silently", () => {
    expect(mount).not.toContain("catch {}")
    expect(mount).toContain('logUiError("hud toggle failed", error)')
    expect(mount).toContain('logUiError("hud pill mouse-up failed", error)')
  })

  test("work-loop poll logs a fault once per distinct failure instead of swallowing it silently", () => {
    const start = mount.indexOf("const fetchWork")
    const poll = mount.slice(start, mount.indexOf("const timer = setInterval", start))
    // The poll runs every second and keeps the last paint on failure, so a dead RPC bridge
    // retried silently forever; an identical repeat must not flood the host log either.
    expect(poll).toContain("} catch (error) {")
    expect(poll).toContain("signature !== lastWorkPollError")
    expect(poll).toContain('logUiError("work-loop poll failed", error)')
    // A successful read clears the memory so a later, identical failure warns again.
    expect(poll).toContain("lastWorkPollError = undefined")
  })

  test("context rows derive straight from the goal — no always-true wiring guard", () => {
    // This mount wires copy and dossier unconditionally, so threading a constant
    // MENU_WIRING through contextRowsFor only re-checks a branch that can never be
    // false. The rows must come from the goal data alone (the render tests in
    // tui-render-card-menu.test.tsx pin that those rows then paint and fire).
    expect(mount).not.toContain("MENU_WIRING")
    expect(mount).not.toContain("wiring.copy")
    expect(mount).toContain("hasReason: Boolean(goal?.reason)")
    expect(mount).toContain("hasDossier: Boolean(goal)")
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
