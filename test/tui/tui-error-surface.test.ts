/**
 * Source-level regression guard for the TUI's user-facing error surfaces. A formatter unit test proves
 * the helper is correct; this test proves the TUI actually uses it and has not reintroduced a raw stack
 * or the copy-pasted `error instanceof Error ? error : error` tautology at any toast/fallback site.
 *
 * Formally kept pin (residual-src-read-test-pins): the `logUiError` sites below are
 * setup-closure call sites with no host harness to fault each callback, so no behavioral
 * equivalent exists.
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
    // One assertion per pre-fix failure site (file:line at the time of the audit):
    // 744 copy, 754 export, 776 verify, 799 reach, 822 sign, 840/852/876 attest,
    // 889 review, 916 seal, 929 index, 951 clear.
    const titles = [
      "copy failed",
      "export failed",
      "verify failed",
      "reach check failed",
      "sign check failed",
      "attest failed",
      "review failed",
      "seal failed",
      "index failed",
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

  test("HUD card button, menu-row, copy, collapse and context-toggle faults reach the host log", () => {
    const card = strip(readFileSync(new URL("../../src/tui/hud/card.tsx", import.meta.url), "utf8"))
    // Every catch in the card guards a host callback (button/menu press, condition copy,
    // menu collapse, context toggle): the panel must survive it, and the fault must log.
    expect(card).not.toMatch(/catch \{\s*\}/)
    expect(card).toContain('logUiError("hud button failed", error)')
    expect(card).toContain('logUiError("hud menu row failed", error)')
    expect(card).toContain('logUiError("hud copy condition failed", error)')
    expect(card).toContain('logUiError("hud menu collapse failed", error)')
    expect(card).toContain('logUiError("hud context toggle failed", error)')
    expect(card.match(/logUiError\(/g) ?? []).toHaveLength(5)
  })

  test("elsewhere fold/jump and view-strip faults reach the host log", () => {
    // The fold toggle, the elsewhere-row jump and the view-strip switch have no in-modal ack:
    // a faulting host callback must still leave a host-log line instead of a dead click.
    const elsewhere = strip(readFileSync(new URL("../../src/tui/dialog/status/elsewhere.tsx", import.meta.url), "utf8"))
    expect(elsewhere).toContain('logUiError("toggle elsewhere failed", error)')
    expect(elsewhere).toContain('logUiError("open elsewhere transcript failed", error)')
    const body = strip(readFileSync(new URL("../../src/tui/dialog/status/body.tsx", import.meta.url), "utf8"))
    expect(body).toContain('logUiError("switch dialog view failed", error)')
  })

  test("dialog body copy and sweep-row faults reach the host log", () => {
    const body = strip(readFileSync(new URL("../../src/tui/dialog/status/body.tsx", import.meta.url), "utf8"))
    // The in-row fail ack still paints on a fault; the host log now also records it, as the
    // HUD-card and history copy catches already do — a transient glyph alone leaves no trace.
    expect(body).not.toContain("catch {")
    for (const title of [
      "copy condition failed",
      "copy reason failed",
      "copy verify failed",
      "copy dossier failed",
      "save dossier failed",
      "verify dossier failed",
      "reach dossier failed",
      "sign dossier failed",
      "seal dossier failed",
      "copy dossier section failed",
    ]) {
      expect(body, `${title} is logged`).toContain(`logUiError("${title}", error)`)
    }
    // The count pins every log call in the file: the 10 row catches above plus the view-switch.
    expect(body.match(/logUiError\(/g) ?? []).toHaveLength(11)
  })

  test("notice-handler and snapshot ack-probe faults reach the host log", () => {
    // The notice handler's toast says "see logs", so its catch must actually log; the snapshot
    // cache's completion-ack probe must not swallow a fault either — intake continues either way.
    const notices = strip(readFileSync(new URL("../../src/tui/notices.ts", import.meta.url), "utf8"))
    const onNotice = notices.slice(notices.indexOf("const onNotice ="), notices.indexOf("const onNoticeInner"))
    expect(onNotice).toContain('logUiError("notice handler failed", error)')
    const cache = strip(readFileSync(new URL("../../src/tui/session-cache.ts", import.meta.url), "utf8"))
    expect(cache).not.toContain("catch {")
    expect(cache).toContain('logUiError("snapshot ack probe failed", error)')
    // The first-view pull and its storage backstop log too: a wedged RPC used to reach neither
    // the mirror nor the host log on `ensure`'s rejection path (see session-cache-ensure tests).
    expect(cache).toContain('logUiError("ensure pull failed", error)')
    expect(cache).toContain('logUiError("ensure storage refresh failed", error)')
    expect(cache.match(/logUiError\(/g) ?? []).toHaveLength(3)
  })

  test("rpc pump event-handler faults reach the host log", () => {
    // A changed/notice/tab event that faults in its handler must not take the render tree
    // down, but a silently swallowed fault reads as a dead pill or a missing notice/tab.
    const pump = strip(readFileSync(new URL("../../src/tui/rpc-pump-setup.ts", import.meta.url), "utf8"))
    expect(pump).not.toContain("catch {")
    expect(pump).toContain('logUiError("changed event handler failed", error)')
    expect(pump).toContain('logUiError("notice event handler failed", error)')
    expect(pump).toContain('logUiError("tab event handler failed", error)')
    // The fourth call is the shared pumpLog sink wired into all three pumps, so a dropped
    // or ended stream (or failed catch-up) is traced instead of re-subscribing silently.
    expect(pump.match(/logUiError\(/g) ?? []).toHaveLength(4)
    expect(pump.match(/log: pumpLog/g) ?? []).toHaveLength(3)
  })

  test("history reason-copy faults reach the host log (ledger and trail)", () => {
    const history = strip(readFileSync(new URL("../../src/tui/history/index.tsx", import.meta.url), "utf8"))
    expect(history).not.toMatch(/catch \{\s*\}/)
    expect(history).toContain('logUiError("history copy reason failed", error)')
    expect(history).toContain('logUiError("history trail copy failed", error)')
    expect(history.match(/logUiError\(/g) ?? []).toHaveLength(2)
  })
})
