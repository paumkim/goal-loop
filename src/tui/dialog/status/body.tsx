/**
 * The `/goal` detail dialog body, extracted so it renders headlessly (script/render/render-dialog.tsx) and stays
 * verifiable without a live TUI. The host owns all chrome (dialog frame, backdrop, Esc) — this is just the
 * content: state line, wrapped condition/evaluator/spend rows, and the history sections. Everything is
 * presentational, rendered from the live snapshot passed in by the caller; theme tokens only.
 */
import { For, Show, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import type { JSX } from "@opentui/solid"
import type { InputRenderable } from "@opentui/core"
import { formatSpend, formatTokens, truncate } from "../../../core/ui/format.ts"
import { findMatches, countMatches } from "../../../core/ui/find.ts"
import { remediationFor, evaluatorHint, motionDisabled, workflowRows } from "../../../core/ui/hud.ts"
import { contextMeter, CONTEXT_BAR_CELLS, relativeTime } from "../../../core/telemetry/history.ts"
import { type GoalSnapshot, type Notice } from "../../../core/foundation/types.ts"
import { buildLoopDossier } from "../../../core/evidence/dossier.ts"
import { dossierLines } from "../../../core/evidence/dossier-view.ts"
import { dossierOutline, type DossierOutlineEntry } from "../../../core/evidence/dossier-outline.ts"
import { verifyAckSegment, type VerifyOutcome } from "../../../core/evidence/verify-record.ts"
import { reachAckSegment, type ReachOutcome } from "../../../core/evidence/reach-record.ts"
import { signAckSegment, type SignOutcome } from "../../../core/evidence/sign-record.ts"
import { sealAckSegment, type SealOutcome } from "../../../core/evidence/dossier-seal.ts"
import { HistoryBlock, type HistoryTheme } from "../../history/index.tsx"
import { Affordance } from "../../affordance.tsx"
import { logUiError } from "../../app-helpers.ts"
import { COPY_ACK_MS, SWEEP_ACK_MS } from "../../constants.ts"
import { LABEL } from "../../../core/telemetry/history.ts"
import { rowAck, SWEEP_FAILURE_ACK } from "./helpers.ts"
import { FixRow } from "./fix-row.tsx"
import { DossierRow } from "./dossier-row.tsx"
import { OutlineRail } from "./outline-rail.tsx"
import { FindBar } from "./find-bar.tsx"
import { ElsewhereBlock } from "./elsewhere.tsx"
import { ViewStrip, type GoalView } from "./view-strip.tsx"

export const StatusDialogBody = (props: {
  goal: GoalSnapshot | undefined
  fallback: string
  theme: HistoryTheme
  /** Live extrapolated elapsed time in ms. */
  elapsedMs: () => number
  /** Reference clock for relative timestamps. */
  nowMs: () => number
  /** When set, clicking the condition row copies the full condition via this callback (host wires clipboard + toast). */
  onCopyCondition?: (condition: string) => void
  /** Reduced-color surface (NO_COLOR / TERM=dumb): drop chromatic accents; weight and glyphs carry meaning. */
  mono?: boolean
  /** When set, clicking the evaluator/reason row copies the raw reason. The row carries an always-mounted faint `copy` affordance cell that brightens on hover; the text never changes. */
  onCopyReason?: (reason: string) => void
  /** When set, clicking the verification section copies the gate's output tail (the raw verifier output, click-to-copy). The section carries the same always-mounted affordance cell. */
  onCopyVerify?: (tail: string) => void
  /** When set, clicking the dossier view's copy row copies the whole record as Markdown (the same document `goal.dossier.copy` writes). The row carries an always-mounted faint `copy` affordance cell that brightens on hover; the text never changes. */
  onCopyDossier?: (dossier: string) => void
  /** When set, the dossier view paints a save row under the copy row: the same document as a file, written once via O_EXCL by the host (`goal.dossier.export`) — never overwrites; the clicked row paints `✓ saved` (ascii `+ saved`) in place for the usual acknowledgment window. Unwired, the row does not paint (the document renders exactly as before). */
  onSaveDossier?: () => void
  /** When set, the dossier view paints a verify row under the save row: one click re-checks every sha the record quotes against the repository at the host's cwd and copies the Markdown verification report (palette twin: `goal.dossier.verify`). The clicked row paints the outcome in place for the usual acknowledgment window (`✓ 6/6 resolve` / ascii `+ 6/6 resolve`). The host returns the outcome counts; a host that returns undefined paints no ack — the click is acknowledged only when the record was actually swept. Unwired, the row does not paint (the document renders exactly as before). */
  onVerifyDossier?: () => VerifyOutcome | undefined
  /** When set, the dossier view paints a reach row under the verify row: one click asks whether every sha the record quotes is an ancestor of HEAD at the host's cwd and copies the Markdown ancestry report (palette twin: `goal.dossier.reach`). The clicked row paints the outcome in place for the usual acknowledgment window (`✓ 6/6 on this line` / ascii `+ 6/6 on this line`). The host returns the outcome counts; a host that returns undefined paints no ack — the click is acknowledged only when the ancestry sweep actually ran. Unwired, the row does not paint (the document renders exactly as before). */
  onReachDossier?: () => ReachOutcome | undefined
  /** When set, the dossier view paints a sign row under the reach row: one click asks whether git verifies a signature on every sha the record quotes, at the host's cwd, and copies the Markdown signature report (palette twin: `goal.dossier.sign`). The clicked row paints the outcome in place for the usual acknowledgment window (`✓ 6/6 signed` / ascii `+ 6/6 signed`). The host returns the outcome counts; a host that returns undefined paints no ack — the click is acknowledged only when the signature sweep actually ran. Unwired, the row does not paint (the document renders exactly as before). */
  onSignDossier?: () => SignOutcome | undefined
  /** The seal row — the record sealed into a file. One click runs all three sweeps (existence, ancestry, the seal) against the repository at the host's cwd and writes the sealed dossier (palette twin `goal.dossier.seal`). Painted only when the host wires this callback. */
  onSealDossier?: () => SealOutcome | undefined
  /** When set, the dossier view paints a mouse-first outline rail left of the document: one chip per `## ` section. Chips carry no hover state — the resting frame is pinned byte-identical (weight never changes under the mouse; a left-click copies THAT section's Markdown (the heading included, verbatim bytes) through this callback; right and middle clicks are inert; the clicked chip paints `✓ copied` (ascii `+ copied`) in place for the usual acknowledgment window. Unwired, the rail does not paint (the document renders exactly as before). */
  onCopyDossierSection?: (label: string, raw: string) => void
  /** When set, an "elsewhere" row carries an always-mounted faint `→ transcript` affordance cell and a left-click asks the host to open that session's transcript route (ui.router.navigate). Read-only chrome — switching sessions stays the host's business. */
  onViewTranscript?: (sessionID: string) => void
  /** Controlled elsewhere overflow (the `+N more` fold). Pair with onToggleExpandedOthers; uncontrolled when absent (local state). */
  expandedOthers?: () => boolean
  /** Fired on elsewhere-fold-row activation. */
  onToggleExpandedOthers?: () => void
  /** When set and returning true, renders a faint "snapshot unavailable" line above the body — the dialog opened from fallback/stale cache because the live get-RPC failed. */
  noticeStale?: () => boolean
  /** Liveness of the foreign-goals list, separate from the own-goal snapshot. A list RPC failure says "elsewhere unavailable" without falsely claiming the local snapshot is stale. Unwired in headless renders. */
  noticeOthersStale?: () => boolean
  /** Bounded per-session notice tail from the host. Toasts fade, but judge-reply failures and retry/loop
   *  notices must stay recallable: the newest three paint in the overview. Unwired in headless renders. */
  trail?: () => readonly Notice[]
  /** The dialog's view tab: `overview` paints the goal's state at a glance; `ledger` the iteration history at full length; `dossier` the whole record as rendered Markdown. Uncontrolled when absent (local state, like the elsewhere fold). Pair with onViewChange for the host-controlled arm. */
  view?: () => "overview" | "ledger" | "dossier"
  /** Fired on tab activation. Pair with `view`. */
  onViewChange?: (view: "overview" | "ledger" | "dossier") => void
  /** Reports the dossier find bar's open state (including the false on tab exit/unmount), so the host can yield single-key chords to typing. */
  onFindOpenChange?: (open: boolean) => void
  /** Other sessions in this directory holding live goals (active/paused), excluding the session under dialog. Read-only awareness; the host owns session switching. Omitted/empty renders no rows. */
  others?: readonly GoalSnapshot[]
  /** Maps a session ID to its dialog-safe label (the mount passes the session slug when the host knows it). Falls back to the id suffix. */
  sessionLabel?: (sessionID: string) => string
}): JSX.Element => {
  const theme = () => props.theme
  // ASCII demotion for dumb terminals (NO_COLOR / TERM=dumb): the context meter becomes ink-density ASCII. Evaluated once per mount.
  const ascii = motionDisabled(process.env) || props.mono === true
  const mono = () => props.mono === true
  // View tabs — `overview` (default; the goal's state at a glance) | `ledger` (the iteration history at full length) | `dossier` (the whole record as rendered Markdown). TUI-local view state: the host wires view/onViewChange and the `t` chord cycles the same signal; unwired, the strip works on local state (the elsewhere-fold pattern). Right/middle clicks are inert; the active tab paints base+bold — weight is the NO_COLOR contract.
  const [localView, setLocalView] = createSignal<"overview" | "ledger" | "dossier">("overview")
  const view = () => props.view?.() ?? localView()
  const setView = (next: GoalView) => {
    const host = props.onViewChange
    if (host) {
      try {
        host(next)
      } catch (error) {
        logUiError("switch dialog view failed", error)
      }
    } else {
      setLocalView(next)
    }
  }
  const ledger = () => view() === "ledger"
  const dossier = () => view() === "dossier"
  // The dossier view's payload: the same document `goal.dossier.copy` writes, memoized on the goal snapshot
  // alone. The clock is sampled untracked at that moment: the 15s tick advances `nowMs`, but a tick with no
  // goal change must not re-run the whole document build (head/outline/line split/match counting) for a
  // byte-identical record. Relative time the view does need live is passed straight to HistoryBlock.
  // Undefined while the goal is absent.
  const dossierText = createMemo(() => {
    const goal = props.goal
    return goal ? buildLoopDossier(goal, untrack(() => props.nowMs())) : undefined
  })
  const dossierRows = createMemo(() => (dossierText() === undefined ? [] : dossierLines(dossierText()!)))
  // The dossier outline rail: one chip per `## ` section of the rendered document. Only painted when the host wires onCopyDossierSection.
  const outline = createMemo(() => (dossierText() === undefined ? [] : dossierOutline(dossierText()!)))
  // Find-in-record — the dossier tab's live spotlight. Mouse-first: a `find` row toggles the find bar (an inline input, a running count, and a close button); closing unmounts the bar and resets the query, so a stale query can never ride a hidden bar. While the query is non-blank, matching lines paint as segmented text (matches bold in the feedback tone — weight is the NO_COLOR contract) and non-matching lines demote to faint. A blank query paints the document exactly as it ever did. No auto-scroll, no guessed offsets — the record scrolls under the host's scrollbox and the spotlight does the finding.
  const [findOpen, setFindOpen] = createSignal(false)
  const [findQuery, setFindQuery] = createSignal("")
  const [findRef, setFindRef] = createSignal<InputRenderable | undefined>(undefined)
  const findQueryNow = () => (findOpen() ? findQuery() : "")
  // Mirror the local bar state to the host once, so every open and close path (toggle, tab exit, unmount)
  // reports through the same outlet. No extra calls at each site to drift out of sync.
  createEffect(() => props.onFindOpenChange?.(findOpen()))
  onCleanup(() => { if (findOpen()) props.onFindOpenChange?.(false) })
  // Per-line match flags and the running occurrence count, computed from the same classified lines the paint consumes — the count can never disagree with the highlight.
  const findLineMatch = createMemo(() => findMatches(dossierRows().map((line) => line.text), findQueryNow()))
  const findCount = createMemo(() => countMatches(dossierRows().map((line) => line.text), findQueryNow()))
  // Focus the input whenever the bar opens — typing lands immediately, no click first. Unfocused when closed; the bar is unmounted on close anyway.
  createEffect(() => {
    if (findOpen()) findRef()?.focus()
  })
  // Leaving the dossier tab always closes and resets the find bar — a stale query can never greet the next visit.
  createEffect(() => {
    if (!dossier()) {
      setFindOpen(false)
      setFindQuery("")
    }
  })
  const label = (text: string) => (
    <text fg={theme().text.faint} flexShrink={0} width={LABEL}>
      {text}
    </text>
  )
  const field = (name: string, children: JSX.Element, wide = false) => (
    <box flexDirection="row" gap={2} alignItems={wide ? "flex-start" : undefined}>
      {label(name)}
      <text wrapMode="word" fg={theme().text.base} flexGrow={wide ? 1 : 0}>
        {children}
      </text>
    </box>
  )
  const g = () => props.goal
  const remediation = () => {
    const goal = g()
    return goal ? remediationFor(goal) : undefined
  }
  // A freshly armed goal teaches one thing: the evaluator reads only the transcript. Gone after turn 1.
  const hint = () => {
    const goal = g()
    return goal ? evaluatorHint(goal) : null
  }
  // Host toasts do not render above the modal, so row copies acknowledge in place: the row's
  // always-mounted affordance cell flips from its verb to `✓ copied` for the window (same grammar
  // as the footer's copy button). The cell owns the ack — nothing else on the row changes.
  const [copied, setCopied] = createSignal<string | null>(null)
  let copiedTimer: ReturnType<typeof setTimeout> | undefined
  // The failure twin of `copied`: the same keys, the same window, the same cell. A handler that throws
  // paints `! failed` instead of throwing out — best-effort semantics kept, but no longer invisible.
  const [failed, setFailed] = createSignal<string | null>(null)
  let failedTimer: ReturnType<typeof setTimeout> | undefined
  const acknowledge = (key: string) => {
    // One ack per row: a fresh success clears a stale failure for the same key.
    if (failed() === key) { setFailed(null); if (failedTimer) clearTimeout(failedTimer) }
    setCopied(key)
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => setCopied(null), COPY_ACK_MS)
  }
  const failAck = (key: string) => {
    if (copied() === key) { setCopied(null); if (copiedTimer) clearTimeout(copiedTimer) }
    setFailed(key)
    if (failedTimer) clearTimeout(failedTimer)
    failedTimer = setTimeout(() => setFailed(null), COPY_ACK_MS)
  }
  onCleanup(() => {
    if (copiedTimer) clearTimeout(copiedTimer)
    if (failedTimer) clearTimeout(failedTimer)
  })
  // The verify row's ack carries the sweep's truth, not just a verb — the counts are all the host returns.
  const [verifyAck, setVerifyAck] = createSignal<string | null>(null)
  let verifyTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    if (verifyTimer) clearTimeout(verifyTimer)
  })
  const verifySuffix = () => verifyAck() ?? ""
  // The reach row's ack carries the ancestry sweep's truth, not just a verb — same contract as the verify row, one question further (HEAD, not the object store).
  const [reachAck, setReachAck] = createSignal<string | null>(null)
  let reachTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    if (reachTimer) clearTimeout(reachTimer)
  })
  const reachSuffix = () => reachAck() ?? ""
  // The sign row's ack carries the signature sweep's truth, not just a verb — same contract as the verify and reach rows, one question further behind the seal.
  const [signAck, setSignAck] = createSignal<string | null>(null)
  let signTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    if (signTimer) clearTimeout(signTimer)
  })
  const signSuffix = () => signAck() ?? ""
  // The seal row's ack carries the sealed file's truth — all three sweeps, one number (palette twin `goal.dossier.seal`).
  const [sealAck, setSealAck] = createSignal<string | null>(null)
  let sealTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    if (sealTimer) clearTimeout(sealTimer)
  })
  const sealSuffix = () => sealAck() ?? ""
  const [reasonHovered, setReasonHovered] = createSignal(false)
  const [conditionHovered, setConditionHovered] = createSignal(false)
  const [verifyHovered, setVerifyHovered] = createSignal(false)
  const [dossierHovered, setDossierHovered] = createSignal(false)
  const [saveHovered, setSaveHovered] = createSignal(false)
  const [verifyDossierHovered, setVerifyDossierHovered] = createSignal(false)
  const [reachDossierHovered, setReachDossierHovered] = createSignal(false)
  const [signDossierHovered, setSignDossierHovered] = createSignal(false)
  const [sealDossierHovered, setSealDossierHovered] = createSignal(false)
  const [findHovered, setFindHovered] = createSignal(false)
  const [closeHovered, setCloseHovered] = createSignal(false)
  const copyCondition = (condition: string) => {
    if (!props.onCopyCondition) return
    try {
      props.onCopyCondition(condition)
      acknowledge("condition")
    } catch (error) {
      logUiError("copy condition failed", error)
      // Best-effort: the host may detach, but the failure still lands in the row's affordance cell.
      failAck("condition")
    }
  }
  const copyReason = (reason: string) => {
    if (!props.onCopyReason) return
    try {
      props.onCopyReason(reason)
      acknowledge("reason")
    } catch (error) {
      logUiError("copy reason failed", error)
      // Best-effort: the host may detach, but the failure still lands in the row's affordance cell.
      failAck("reason")
    }
  }
  const copyVerify = (tail: string, command: string) => {
    if (!props.onCopyVerify) return
    try {
      props.onCopyVerify(tail || command)
      acknowledge("verify")
    } catch (error) {
      logUiError("copy verify failed", error)
      // Best-effort: the host may detach, but the failure still lands in the row's affordance cell.
      failAck("verify")
    }
  }
  const copyDossier = () => {
    const text = dossierText()
    if (!props.onCopyDossier || text === undefined) return
    try {
      props.onCopyDossier(text)
      acknowledge("dossier")
    } catch (error) {
      logUiError("copy dossier failed", error)
      // Best-effort: the host may detach, but the failure still lands in the row's affordance cell.
      failAck("dossier")
    }
  }
  // The save row's side effect lives in the host (one O_EXCL write, toasted there); the row acknowledgment only mirrors the copy row's optimistic grammar.
  const saveDossier = () => {
    if (!props.onSaveDossier) return
    try {
      props.onSaveDossier()
      acknowledge("save")
    } catch (error) {
      logUiError("save dossier failed", error)
      // Best-effort: the host may detach, but the failure still lands in the row's affordance cell.
      failAck("save")
    }
  }
  // The verify row's side effect lives in the host (one probe per quoted sha + a report copy, toasted there); the row paints only the outcome the host reports back. A host that returns undefined ran nothing the UI can attest to — no ack.
  const verifyDossier = () => {
    if (!props.onVerifyDossier) return
    try {
      const outcome = props.onVerifyDossier()
      if (outcome) {
        setVerifyAck(verifyAckSegment(outcome, ascii))
        if (verifyTimer) clearTimeout(verifyTimer)
        verifyTimer = setTimeout(() => setVerifyAck(null), SWEEP_ACK_MS)
      }
    } catch (error) {
      logUiError("verify dossier failed", error)
      // Best-effort: reuse the sweep's own ack signal so the row carries one ack — its failure.
      setVerifyAck(SWEEP_FAILURE_ACK)
      if (verifyTimer) clearTimeout(verifyTimer)
      verifyTimer = setTimeout(() => setVerifyAck(null), SWEEP_ACK_MS)
    }
  }
  // The reach row's side effect lives in the host (one probe per quoted sha + a report copy, toasted there); the row paints only the outcome the host reports back. A host that returns undefined ran nothing the UI can attest to — no ack.
  const reachDossier = () => {
    if (!props.onReachDossier) return
    try {
      const outcome = props.onReachDossier()
      if (outcome) {
        setReachAck(reachAckSegment(outcome, ascii))
        if (reachTimer) clearTimeout(reachTimer)
        reachTimer = setTimeout(() => setReachAck(null), SWEEP_ACK_MS)
      }
    } catch (error) {
      logUiError("reach dossier failed", error)
      // Best-effort: reuse the sweep's own ack signal so the row carries one ack — its failure.
      setReachAck(SWEEP_FAILURE_ACK)
      if (reachTimer) clearTimeout(reachTimer)
      reachTimer = setTimeout(() => setReachAck(null), SWEEP_ACK_MS)
    }
  }
  // The sign row's side effect lives in the host (one probe pair per quoted sha + a report copy, toasted there); the row paints only the outcome the host reports back. A host that returns undefined ran nothing the UI can attest to — no ack.
  const signDossier = () => {
    if (!props.onSignDossier) return
    try {
      const outcome = props.onSignDossier()
      if (outcome) {
        setSignAck(signAckSegment(outcome, ascii))
        if (signTimer) clearTimeout(signTimer)
        signTimer = setTimeout(() => setSignAck(null), SWEEP_ACK_MS)
      }
    } catch (error) {
      logUiError("sign dossier failed", error)
      // Best-effort: reuse the sweep's own ack signal so the row carries one ack — its failure.
      setSignAck(SWEEP_FAILURE_ACK)
      if (signTimer) clearTimeout(signTimer)
      signTimer = setTimeout(() => setSignAck(null), SWEEP_ACK_MS)
    }
  }
  // The seal row's side effect lives in the host (three probe sweeps + one O_EXCL file write, toasted there); the row paints only the outcome the host reports back. A host that returns undefined ran nothing the UI can attest to — no ack.
  const sealDossier = () => {
    if (!props.onSealDossier) return
    try {
      const outcome = props.onSealDossier()
      if (outcome) {
        setSealAck(sealAckSegment(outcome, ascii))
        if (sealTimer) clearTimeout(sealTimer)
        sealTimer = setTimeout(() => setSealAck(null), SWEEP_ACK_MS)
      }
    } catch (error) {
      logUiError("seal dossier failed", error)
      // Best-effort: reuse the sweep's own ack signal so the row carries one ack — its failure.
      setSealAck(SWEEP_FAILURE_ACK)
      if (sealTimer) clearTimeout(sealTimer)
      sealTimer = setTimeout(() => setSealAck(null), SWEEP_ACK_MS)
    }
  }
  // A section chip quotes its section, bytes verbatim — the same "the record, whole" contract as the copy row, narrowed to one section.
  const copySection = (entry: DossierOutlineEntry) => {
    if (!props.onCopyDossierSection) return
    try {
      props.onCopyDossierSection(entry.label, entry.raw)
      acknowledge(`section:${entry.id}`)
    } catch (error) {
      logUiError("copy dossier section failed", error)
      // Best-effort: the host may detach, but the failure still lands in the chip's affordance cell.
      failAck(`section:${entry.id}`)
    }
  }
  // The find bar's toggle and close — one mouse grammar, both directions. Closing unmounts the bar and resets the query so a stale query can never ride a hidden bar. No chord, no footer furniture; the row is the discovery surface.
  const toggleFind = () => {
    if (findOpen()) {
      setFindQuery("")
      setFindOpen(false)
      return
    }
    setFindOpen(true)
  }
  const closeFind = () => {
    setFindQuery("")
    setFindOpen(false)
  }
  // View-tab renderers: plain functions over the state already owned above, not new components —
  // each keeps its own Show gate, JSX order and handler wiring. The history block is mounted once
  // outside the view gates (overview and ledger share it), so a tab flip cannot dispose its local
  // copy acknowledgments or its uncontrolled fold.
  // The history — the overview paints it (the bar defines level (c) as condition + history + timeline
  // + verify tail + context meter); the ledger tab is the focus view: the state row, the strip and
  // exactly this block, nothing else; the dossier tab does not paint it — the document carries it whole.
  const renderHistory = (goal: () => GoalSnapshot): JSX.Element => (
          <Show when={!dossier()}>
              <HistoryBlock goal={goal()} theme={theme()} elapsedMs={props.elapsedMs} nowMs={props.nowMs} mono={mono()} onCopyReason={props.onCopyReason} marginTop={-1} />
          </Show>
  )
  /** The three newest workflow signals, newest first; an unwired host paints nothing. */
  const trailRows = (): readonly Notice[] => (props.trail?.() ?? []).slice(-3).reverse()
  const renderOverview = (goal: () => GoalSnapshot): JSX.Element => (
    <Show when={view() === "overview"}>
            <box flexDirection="column" gap={0}>
          <ViewStrip goal={goal()} theme={theme()} view={view()} onSelect={setView} elapsedMs={props.elapsedMs} mono={mono()} />
          {/* Hidden workflow, brought into the light. Judge phase, delegated children, the queued steer,
              compact backoff and the verification receipt already ride the snapshot but used to live only
              in the transcript. Gated on fields ordinary goals never carry, so the 29 pinned frames stay
              byte-identical; the rows are additive and bounded (one per active stage). */}
          <Show when={workflowRows(goal(), ascii).length > 0}>
            <box flexDirection="column" gap={0}>
              <For each={workflowRows(goal(), ascii)}>{(row) => (
                <box flexDirection="row" gap={2}>
                  {label(row.label)}
                  <text wrapMode="word" flexGrow={1} fg={row.tone === "warning"
                    ? (mono() ? theme().text.base : theme().text.feedback.warning.base)
                    : row.tone === "success"
                      ? (mono() ? theme().text.base : theme().text.feedback.info.base)
                      : theme().text.muted}>
                    {row.text}
                  </text>
                </box>
              )}</For>
            </box>
          </Show>
          {/* Persistent signals — a toast lasts seconds, the transcript scrolls; these stay. Bounded to
              three newest rows so the overview remains a glance, not a log. */}
          <Show when={trailRows().length > 0}>
            <box flexDirection="column" gap={0}>
              {label("signals")}
              <For each={trailRows()}>{(notice) => (
                <box flexDirection="row" gap={2}>
                  <text wrapMode="none" flexShrink={0} width={LABEL} fg={theme().text.faint}>{notice.kind}</text>
                  <text wrapMode="word" flexGrow={1} fg={notice.level === "error" || notice.level === "warning"
                    ? (mono() ? theme().text.base : theme().text.feedback.warning.base)
                    : theme().text.muted}>
                    {truncate(notice.message.replace(/\s+/g, " "), 96)}
                  </text>
                </box>
              )}</For>
            </box>
          </Show>
          {/* condition — click to copy the full text (host wires clipboard + toast via onCopyCondition) */}
          <box flexDirection="row" gap={2} alignItems="flex-start" onMouseUp={(event) => { if (event.button !== 0) return; event.stopPropagation(); copyCondition(goal().condition) }} onMouseOver={() => setConditionHovered(true)} onMouseOut={() => setConditionHovered(false)}>
            {label("goal")}
            <text wrapMode="word" fg={theme().text.base} flexGrow={1}>
              {goal().condition}
            </text>
            <Affordance theme={theme()} mono={mono} verb="copy" hovered={conditionHovered()} ack={rowAck("condition", copied(), failed(), ascii ? "+ copied" : "✓ copied")} />
          </box>
          {/* evaluator/reason — click to copy the raw text (host wires clipboard + toast via onCopyReason) */}
          <Show when={goal().reason}>
            {(reason) => (
              <Show
                when={props.onCopyReason}
                fallback={field(goal().status === "active" ? "evaluator" : "reason", reason(), true)}
              >
                <box flexDirection="row" gap={2} alignItems="flex-start" onMouseUp={(event) => { if (event.button !== 0) return; event.stopPropagation(); copyReason(reason()) }} onMouseOver={() => setReasonHovered(true)} onMouseOut={() => setReasonHovered(false)}>
                  {label(goal().status === "active" ? "evaluator" : "reason")}
                  <text wrapMode="word" fg={theme().text.base} flexGrow={1}>
                    {reason()}
                  </text>
                  <Affordance theme={theme()} mono={mono} verb="copy" hovered={reasonHovered()} ack={rowAck("reason", copied(), failed(), ascii ? "+ copied" : "✓ copied")} />
                </box>
              </Show>
            )}
          </Show>
          {/* teaching empty state — freshly armed goal, gone after the first turn */}
          <Show when={hint()}>
            {(h) => (
              <box flexDirection="row" gap={2}>
                {label("hint")}
                <text wrapMode="word" flexGrow={1} fg={theme().text.muted}>
                  {h().full}
                </text>
              </box>
            )}
          </Show>
          {/* failure is a first-class screen — exact remediation, never a vague warning; painted only when a remedy exists (a nominal goal keeps the dashboard lean) */}
          <Show when={remediation()}>{(fix) => <FixRow theme={theme()} mono={mono} fix={fix()} />}</Show>
          {/* verification gate — the last `evaluator.verifyCommand` run and the output it produced; the met verdict was held to this command. Click to copy the tail (host wires clipboard + toast via onCopyVerify) */}
          <Show when={goal().lastVerify}>
            {(verify) => {
              const ok = () => verify().code === 0
              const glyph = () => (ok() ? (ascii ? "+" : "\u2713") : ascii ? "x" : "\u2717")
              const outcome = () => (ok() ? "exit 0" : verify().timedOut ? "timed out" : `exit ${verify().code ?? "unknown"}`)
              const glyphColor = () => (mono() ? theme().text.base : ok() ? theme().text.feedback.info.base : theme().text.feedback.warning.base)
              const inner = () => (
                <box flexDirection="column" flexGrow={1}>
                  <box flexDirection="row" gap={1}>
                    <text wrapMode="none" fg={mono() ? theme().text.base : theme().text.faint}>$</text>
                    <text wrapMode="word" flexGrow={1} fg={theme().text.base}>
                      {verify().command}
                    </text>
                  </box>
                  <box flexDirection="row" gap={1}>
                    <text wrapMode="none" fg={glyphColor()}>{glyph()}</text>
                    <text wrapMode="none" flexShrink={0} fg={theme().text.muted}>
                      {`${outcome()} · ${relativeTime(verify().at, props.nowMs())}`}
                    </text>
                  </box>
                  <Show when={verify().tail}>
                    {(t) => (
                      <text wrapMode="word" fg={theme().text.faint}>
                        {t()}
                      </text>
                    )}
                  </Show>
                </box>
              )
              return (
                <Show
                  when={props.onCopyVerify}
                  fallback={<box flexDirection="row" gap={2}>{label("verify")}{inner()}</box>}
                >
                  <box flexDirection="row" gap={2} onMouseUp={(event) => { if (event.button !== 0) return; event.stopPropagation(); copyVerify(verify().tail ?? "", verify().command) }} onMouseOver={() => setVerifyHovered(true)} onMouseOut={() => setVerifyHovered(false)}>
                    {label("verify")}
                    {inner()}
                    <Affordance theme={theme()} mono={mono} verb="copy" hovered={verifyHovered()} ack={rowAck("verify", copied(), failed(), ascii ? "+ copied" : "✓ copied")} />
                  </box>
                </Show>
              )
            }}
          </Show>
          <Show when={goal().spend}>{(spend) => field("spend", formatSpend(spend()))}</Show>
          {/* context estimate vs the selected model's usable window (OpenCode v2's inputWindow(model.limit)); without a known window only the bare count paints; omitted entirely when the server could not estimate */}
          <Show when={goal().contextSize !== undefined}>
            {(() => {
              // OpenCode's real model window is the only capacity; without one the bare count row paints.
              const capacity = () => goal().contextLimit
              const meter = () => contextMeter(goal().contextSize as number, capacity(), CONTEXT_BAR_CELLS, ascii)
              const hot = () => meter().hot
              const fg = () => (mono() ? theme().text.base : hot() ? theme().text.feedback.warning.base : theme().text.feedback.info.base)
              return (
                <box flexDirection="row" gap={2}>
                  {label("context")}
                  <Show
                    when={capacity() !== undefined}
                    fallback={
                      <box flexDirection="row" gap={1}>
                        <text wrapMode="none" fg={theme().text.muted}>{`~${formatTokens(goal().contextSize as number)} tokens`}</text>
                      </box>
                    }
                  >
                    <text wrapMode="none" fg={fg()}>{meter().text}</text>
                    <text wrapMode="none" fg={mono() ? theme().text.muted : hot() ? theme().text.feedback.warning.base : theme().text.muted}>
                      {`~${formatTokens(goal().contextSize as number)} of ${formatTokens(capacity() as number)} · ${meter().pct}%`}
                    </text>
                  </Show>
                </box>
              )
            })()}
          </Show>
            </box>
    </Show>
  )
  const renderLedger = (goal: () => GoalSnapshot): JSX.Element => (
    <Show when={ledger()}>
          {/* failure is a first-class screen on the ledger too — the fix row is the one row the focus view keeps; exact remediation, never a vague warning, painted only when a remedy exists */}
          <Show when={ledger() && remediation()}>{(fix) => <FixRow theme={theme()} mono={mono} fix={fix()} />}</Show>
          {/* the strip for the ledger view — same grammar, painted under the ledger's own Show so the tab flip remounts it with the rest of the branch; absent in dossier (the record is whole) and in overview (painted by the overview branch). It sits directly above the history Show; the section's marginTop=-1 cancels the gap row the column would otherwise leave. */}
          <Show when={ledger()}><ViewStrip goal={goal()} theme={theme()} view={view()} onSelect={setView} elapsedMs={props.elapsedMs} mono={mono()} /></Show>
    </Show>
  )
  // The dossier — the whole record as rendered Markdown: the copy row rides the same click grammar as
  // the other rows, then the document itself, line for line, structural markers lifted into weight/tone.
  // Everything the other views paint scatters as chrome; this is the record, whole.
  const renderDossier = (goal: () => GoalSnapshot): JSX.Element => (
          <Show when={dossier()}>
            <box flexDirection="column" gap={1}>
              <ViewStrip goal={goal()} theme={theme()} view={view()} onSelect={setView} elapsedMs={props.elapsedMs} mono={mono()} />
              {props.onCopyDossier
                ? (
                  <box flexDirection="row" gap={2} onMouseUp={(event) => { if (event.button !== 0) return; event.stopPropagation(); copyDossier() }} onMouseOver={() => setDossierHovered(true)} onMouseOut={() => setDossierHovered(false)}>
                    {label("dossier")}
                    <text wrapMode="word" flexGrow={1} fg={theme().text.base}>
                      {"the whole record as markdown"}
                    </text>
                    <Affordance theme={theme()} mono={mono} verb="copy" hovered={dossierHovered()} ack={rowAck("dossier", copied(), failed(), ascii ? "+ copied" : "✓ copied")} />
                  </box>
                )
                : (
                  <box flexDirection="row" gap={2}>
                    {label("dossier")}
                    <text wrapMode="word" flexGrow={1} fg={theme().text.muted}>
                      {"the whole record as markdown"}
                    </text>
                  </box>
                )}
              {/* the save row — the record as a file, one click, O_EXCL on the host side. Same click grammar and hover affordance as the copy row; painted only when the host wires onSaveDossier. No chord, no footer furniture; the palette is the discovery surface */}
              {props.onSaveDossier
                ? (
                  <box flexDirection="row" gap={2} onMouseUp={(event) => { if (event.button !== 0) return; event.stopPropagation(); saveDossier() }} onMouseOver={() => setSaveHovered(true)} onMouseOut={() => setSaveHovered(false)}>
                    {label("save")}
                    <text wrapMode="word" flexGrow={1} fg={theme().text.base}>
                      {"the whole record as a file"}
                    </text>
                    <Affordance theme={theme()} mono={mono} verb="save" hovered={saveHovered()} ack={rowAck("save", copied(), failed(), ascii ? "+ saved" : "✓ saved")} />
                  </box>
                )
                : null}
              {/* the verify row — the record, on trial. One click re-checks every sha the ledger quotes against the repository at the host's cwd and copies the Markdown verification report (palette twin `goal.dossier.verify`). zIndex 1 for the same reason as the find row: the hit grid awards a cell to the last render pass over it. Painted only when the host wires onVerifyDossier. No chord, no footer furniture; the palette is the discovery surface */}
              {props.onVerifyDossier
                ? (
                  <box flexDirection="row" gap={2} zIndex={1} onMouseUp={(event) => { if (event.button !== 0) return; event.stopPropagation(); verifyDossier() }} onMouseOver={() => setVerifyDossierHovered(true)} onMouseOut={() => setVerifyDossierHovered(false)}>
                    {label("verify")}
                    <text wrapMode="word" flexGrow={1} fg={theme().text.base}>
                      {`the shas the record quotes, checked${verifySuffix()}`}
                    </text>
                    <Affordance theme={theme()} mono={mono} verb="verify" hovered={verifyDossierHovered()} width={6} />
                  </box>
                )
                : null}
              {/* the reach row — the record, in reach. One click asks whether every sha the ledger quotes is an ancestor of HEAD at the host's cwd and copies the Markdown ancestry report (palette twin `goal.dossier.reach`). zIndex 1 for the same reason as the find row: the hit grid awards a cell to the last render pass over it. Painted only when the host wires onReachDossier. No chord, no footer furniture; the palette is the discovery surface */}
              {props.onReachDossier
                ? (
                  <box flexDirection="row" gap={2} zIndex={1} onMouseUp={(event) => { if (event.button !== 0) return; event.stopPropagation(); reachDossier() }} onMouseOver={() => setReachDossierHovered(true)} onMouseOut={() => setReachDossierHovered(false)}>
                    {label("reach")}
                    <text wrapMode="word" flexGrow={1} fg={theme().text.base}>
                      {`the shas the record quotes, on this line${reachSuffix()}`}
                    </text>
                    <Affordance theme={theme()} mono={mono} verb="reach" hovered={reachDossierHovered()} width={6} />
                  </box>
                )
                : null}
              {/* the sign row — the record, under seal. One click asks whether git verifies a signature on every sha the ledger quotes at the host's cwd and copies the Markdown signature report (palette twin `goal.dossier.sign`). zIndex 1 for the same reason as the reach row. Painted only when the host wires onSignDossier. No chord, no footer furniture; the palette is the discovery surface */}
              {props.onSignDossier
                ? (
                  <box flexDirection="row" gap={2} zIndex={1} onMouseUp={(event) => { if (event.button !== 0) return; event.stopPropagation(); signDossier() }} onMouseOver={() => setSignDossierHovered(true)} onMouseOut={() => setSignDossierHovered(false)}>
                    {label("sign")}
                    <text wrapMode="word" flexGrow={1} fg={theme().text.base}>
                      {`the shas the record quotes, signed${signSuffix()}`}
                    </text>
                    <Affordance theme={theme()} mono={mono} verb="sign" hovered={signDossierHovered()} width={6} />
                  </box>
                )
                : null}
              {/* the seal row — the record, sealed. One click runs all three sweeps (existence, ancestry, the seal) and writes the sealed dossier as one O_EXCL file (palette twin `goal.dossier.seal`). zIndex 1 for the same reason as the sign row. Painted only when the host wires onSealDossier. No chord, no footer furniture; the palette is the discovery surface */}
              {props.onSealDossier
                ? (
                  <box flexDirection="row" gap={2} zIndex={1} onMouseUp={(event) => { if (event.button !== 0) return; event.stopPropagation(); sealDossier() }} onMouseOver={() => setSealDossierHovered(true)} onMouseOut={() => setSealDossierHovered(false)}>
                    {label("seal")}
                    <text wrapMode="word" flexGrow={1} fg={theme().text.base}>
                      {`the record, sealed into a file${sealSuffix()}`}
                    </text>
                    <Affordance theme={theme()} mono={mono} verb="seal" hovered={sealDossierHovered()} width={6} />
                  </box>
                )
                : null}
              <FindBar open={findOpen()} hovered={findHovered()} closeHovered={closeHovered()} count={findCount()} theme={theme()} mono={mono()} onToggle={toggleFind} onClose={closeFind} setHovered={setFindHovered} setCloseHovered={setCloseHovered} setQuery={setFindQuery} setRef={setFindRef} />
              <box flexDirection="row" gap={2}>
                <Show when={props.onCopyDossierSection}>
                  <OutlineRail outline={outline()} copied={copied()} failed={failed()} ascii={ascii} theme={theme()} onCopySection={copySection} />
                </Show>
                <box flexDirection="column" gap={0}>
                  <For each={dossierRows()}>{(line, i) => <DossierRow line={line} theme={theme()} query={findQueryNow()} matched={findLineMatch()[i()] ?? false} />}</For>
                </box>
              </box>
            </box>
          </Show>
  )
  return (
    <box flexDirection="column" gap={0}>
      <Show when={props.noticeStale?.()}>
        <text wrapMode="word" fg={theme().text.faint}>{"snapshot unavailable - showing last known state"}</text>
      </Show>
      <Show when={g()} fallback={<text wrapMode="word" fg={theme().text.base}>{props.fallback}</text>}>
        {(goal) => (
        <box flexDirection="column" gap={1} paddingRight={1}>
          {renderOverview(goal)}
          {renderLedger(goal)}
          {renderDossier(goal)}
          {renderHistory(goal)}
          <ElsewhereBlock overview={view() === "overview"} noticeOthersStale={props.noticeOthersStale} others={props.others} ownSessionID={g()?.sessionID} theme={theme()} mono={mono()} ascii={ascii} sessionLabel={props.sessionLabel} onViewTranscript={props.onViewTranscript} expandedOthers={props.expandedOthers} onToggleExpandedOthers={props.onToggleExpandedOthers} />
        </box>
        )}
      </Show>
    </box>
  )
}
