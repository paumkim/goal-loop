/**
 * The status dialog's keyboard commands, as a pure factory — so the advertised keymap (the footer's
 * `up/down`, `pgup/pgdn`, `home/end`, and the `p` / `c` / `x` chords, plus the reason chord `r`) is
 * testable without the host. The TUI plugin spreads the returned commands straight into
 * `context.keymap.layer({ mode: "global", priority: 100, ... })`; this module imports nothing from
 * @opentui on purpose. The structural command shape matches the host's KeymapCommand contract —
 * the site that consumes it type-checks against the real one, so drift fails the build.
 *
 * When the host also wires `transcriptFor` + `openTranscript` (the elsewhere block's jump route),
 * four digit chords join the factory — `1`..`4` open the transcript of the matching elsewhere row.
 * Keyboard parity for the mouse affordance the dialog paints; absent wiring, no digits exist.
 * When the host additionally wires `foreignMoreVisible` + `toggleForeignMore` (the elsewhere overflow
 * fold), the `m` chord joins after the digits — it flips the same controlled flag the click-to-expand
 * fold row flips. Absent wiring, no chord exists. The `t` chord (cycles the view tab: overview →
 * ledger → dossier) joins after `m` when the host wires `toggleView` — the keyboard twin of the tab
 * strip. Absent wiring, no chord exists. None of the three is advertised in the footer (the three
 * plugin chords stay p/c/x); they ride the same grammar as `r`.
 *
 * When the host wires `findOpen`, the single-letter and digit chords disarm while the dossier's find
 * input is open — those keystrokes belong to the query, never to a dialog command.
 */

/** Cells one arrow key scrolls the dialog body. */
export const DIALOG_LINE_CELLS = 3
/** Cells one page key scrolls — a page of dense rail rows. */
export const DIALOG_PAGE_CELLS = 15
/** scrollTo target for the `end` chord: beyond any real scroll height. */
export const SCROLL_END = Number.MAX_SAFE_INTEGER

/**
 * One error boundary for every keyboard handler: a dead snapshot or a detached scrollbox must never throw
 * out of a key event. Both key tables route their state updates through here, so the swallow-and-log posture
 * has a single definition instead of 21 copy-pasted `try`/`catch` blocks. The failure still reaches the host
 * log — a swallowed fault with no line anywhere reads as a key that simply does nothing.
 */
export const safeRun = (fn: () => void): void => {
  try {
    fn()
  } catch (error) {
    // Same guarded posture as `logUiError` in src/tui/app-helpers.ts, restated here because core must not
    // import the TUI layer. A broken console is the one failure this boundary may not propagate.
    try {
      console.error("goal-loop: key handler failed", error)
    } catch {
      // Logging must never take the key event down.
    }
  }
}

/** Structural twin of the host's KeymapCommand (run signature included). */
interface DialogStatusCommand {
  readonly id: string
  readonly title: string
  readonly group: string
  readonly bind: string
  readonly enabled: () => boolean
  /** Returning false tells the host's keymap to keep dispatching (an open find input still sees the key). */
  readonly run: (input?: string, event?: unknown) => void | false
}

export interface DialogStatusDeps {
  /** True while the status dialog is open — the layer's own gate decides reachability; each command gates itself the same way. */
  readonly open: () => boolean
  /** True while the dossier's find input is open. Single-letter and digit chords yield to typing then; absent, no find bar exists and the chords stay armed. */
  readonly findOpen?: () => boolean
  /** The session the dialog is showing, if any. */
  readonly session: () => string | undefined
  /** Toggle the pinned condition for a session. */
  readonly togglePin: (sessionID: string | undefined) => void
  /** Expand or fold older iterations (the rail's `x` chord and its fold row). */
  readonly toggleExpanded: () => void
  /** The dialog goal's condition, when the snapshot has one. */
  readonly condition: () => string | undefined
  /** The dialog goal's reason, when the snapshot has one. */
  readonly reason: () => string | undefined
  /**
   * Clipboard write; mirrors the host's copyToClipboard argument order. `what` defaults to "condition".
   * Returns whether the write succeeded, so the caller flashes the in-modal ack only on success; a
   * refused clipboard already surfaces its own toast and must not also claim the copy worked.
   */
  readonly copy: (text: string, sessionID: string | undefined, what?: "condition" | "reason" | "summary") => boolean
  /** In-modal acknowledgment — the footer's `[copied]` flip. */
  readonly flashCopied: () => void
  /** Scroll the dialog body by a signed cell delta (negative = up). */
  readonly scrollBy: (cells: number) => void
  /** Jump the dialog body to an absolute cell offset. */
  readonly scrollTo: (cell: number) => void
  /** The sessionID of elsewhere row `index` (1-based, paint order), or undefined when no such row is painted. Wired together with openTranscript; either alone yields no digit chords. */
  readonly transcriptFor?: (index: number) => string | undefined
  /** Open the transcript route for `sessionID`. */
  readonly openTranscript?: (sessionID: string) => void
  /** Whether more than the elsewhere fold cap of live foreign goals is painted — arms the `m` chord. Wired together with toggleForeignMore. */
  readonly foreignMoreVisible?: () => boolean
  /** Flip the elsewhere overflow fold (the same controlled flag the fold row flips). */
  readonly toggleForeignMore?: () => void
  /** Cycle the dialog's view tab (overview → ledger → dossier) — the keyboard twin of the strip. Single dep; the host wires it whenever the strip is live. */
  readonly toggleView?: () => void
}

/**
 * The ten core commands, in footer-reading order (pin, fold, copies, then the scroll ladder). Sixteen with every wired extra in place — the four digit chords, `m`, and the `t` view chord, none of them counted twice.
 * Every handler routes through `safeRun`: its errors are logged and swallowed, never thrown out
 * of a key event — host modal chrome owns the interaction, the plugin owns nothing here.
 */
export const dialogStatusCommands = (deps: DialogStatusDeps): readonly DialogStatusCommand[] => {
  const enabled = () => deps.open()
  // The find bar's inline input owns single-letter and digit keys while it is open. Those chords are
  // unreachable then (so the host never consumes the keystroke), and a direct dispatch still yields
  // to typing by returning false. Scroll keys keep the plain dialog-open gate.
  const typing = () => deps.findOpen?.() === true
  const chordEnabled = () => deps.open() && !typing()
  return [
    {
      id: "goal.status.pin",
      title: "Goal status: toggle pinned condition",
      group: "Goal",
      bind: "p",
      enabled: chordEnabled,
      run: () => {
        if (typing()) return false
        safeRun(() => {
          deps.togglePin(deps.session())
        })
      },
    },
    {
      id: "goal.status.history",
      title: "Goal status: show or fold older iterations",
      group: "Goal",
      bind: "x",
      enabled: chordEnabled,
      run: () => {
        if (typing()) return false
        safeRun(() => {
          deps.toggleExpanded()
        })
      },
    },
    {
      id: "goal.status.copy",
      title: "Goal status: copy condition",
      group: "Goal",
      bind: "c",
      enabled: chordEnabled,
      run: () => {
        if (typing()) return false
        safeRun(() => {
          const text = deps.condition()
          if (!text) return
          if (deps.copy(text, deps.session())) deps.flashCopied()
        })
      },
    },
    {
      // Keyboard twin of clicking the evaluator/reason row: the same payload, in-modal ack for free.
      id: "goal.status.copy-evaluator-reason",
      title: "Goal status: copy evaluator reason",
      group: "Goal",
      bind: "r",
      enabled: chordEnabled,
      run: () => {
        if (typing()) return false
        safeRun(() => {
          const text = deps.reason()
          if (!text) return
          if (deps.copy(text, deps.session(), "reason")) deps.flashCopied()
        })
      },
    },
    ...(deps.transcriptFor && deps.openTranscript
      ? [1, 2, 3, 4].map(
          (row): DialogStatusCommand => ({
            id: `goal.status.transcript-${row}`,
            title: `Goal status: open transcript of other session ${row}`,
            group: "Goal",
            bind: String(row),
            enabled: () => deps.open() && !typing() && Boolean(deps.transcriptFor?.(row)),
            run: () => {
              if (typing()) return false
              // Same swallow posture as every chord here — a detached host or a stale row must never throw out of a key event.
              safeRun(() => {
                const id = deps.transcriptFor?.(row)
                if (id) deps.openTranscript?.(id)
              })
            },
          }),
        )
      : []),
    ...(deps.foreignMoreVisible && deps.toggleForeignMore
      ? [
          {
            id: "goal.status.elsewhere-more",
            title: "Goal status: show or fold the other sessions list",
            group: "Goal",
            bind: "m",
            enabled: () => deps.open() && !typing() && deps.foreignMoreVisible?.() === true,
            run: () => {
              if (typing()) return false
              // Same swallow posture as every chord here.
              safeRun(() => {
                deps.toggleForeignMore?.()
              })
            },
          } satisfies DialogStatusCommand,
        ]
      : []),
    ...(deps.toggleView
      ? [
          {
            id: "goal.status.view-toggle",
            title: "Goal status: cycle the views (overview, iteration ledger, dossier)",
            group: "Goal",
            bind: "t",
            enabled: chordEnabled,
            run: () => {
              if (typing()) return false
              // Same swallow posture as every chord here.
              safeRun(() => {
                deps.toggleView?.()
              })
            },
          } satisfies DialogStatusCommand,
        ]
      : []),
    {
      id: "goal.status.scroll-up",
      title: "Goal status: scroll up",
      group: "Goal",
      bind: "up",
      enabled,
      run: () => {
        safeRun(() => {
          deps.scrollBy(-DIALOG_LINE_CELLS)
        })
      },
    },
    {
      id: "goal.status.scroll-down",
      title: "Goal status: scroll down",
      group: "Goal",
      bind: "down",
      enabled,
      run: () => {
        safeRun(() => {
          deps.scrollBy(DIALOG_LINE_CELLS)
        })
      },
    },
    {
      id: "goal.status.page-up",
      title: "Goal status: page up",
      group: "Goal",
      bind: "pageup",
      enabled,
      run: () => {
        safeRun(() => {
          deps.scrollBy(-DIALOG_PAGE_CELLS)
        })
      },
    },
    {
      id: "goal.status.page-down",
      title: "Goal status: page down",
      group: "Goal",
      bind: "pagedown",
      enabled,
      run: () => {
        safeRun(() => {
          deps.scrollBy(DIALOG_PAGE_CELLS)
        })
      },
    },
    {
      id: "goal.status.home",
      title: "Goal status: scroll to start",
      group: "Goal",
      bind: "home",
      enabled,
      run: () => {
        safeRun(() => {
          deps.scrollTo(0)
        })
      },
    },
    {
      id: "goal.status.end",
      title: "Goal status: scroll to end",
      group: "Goal",
      bind: "end",
      enabled,
      run: () => {
        safeRun(() => {
          deps.scrollTo(SCROLL_END)
        })
      },
    },
  ]
}
