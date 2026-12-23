/**
 * The false "tool unavailable" claim is the one belief the agent carries forward in its recaps even
 * though the plugin registered the tool unconditionally. `toolAvailabilityNudge` turns the latest
 * assistant text into one polite reminder naming the tool and the search remedy.
 */
import { describe, expect, test } from "bun:test"
import { toolAvailabilityNudge } from "../../src/core/prompts/tool-claim.ts"

const assistant = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] })
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] })

describe("toolAvailabilityNudge", () => {
  test("a claim that goal_reset_context is not in the tool set yields one polite reminder", () => {
    const nudge = toolAvailabilityNudge([
      user("keep going"),
      assistant("No lease: hunt exhausted.\n\n(As before: goal_reset_context isn't in this session's tool set, so the recap was carried forward manually.)"),
    ])
    expect(nudge).toBeDefined()
    expect(nudge).toContain("goal_reset_context")
    expect(nudge).toContain('search("goal_reset_context")')
    expect(nudge).toContain("please use it")
  })

  test("a flat text message and a sibling tool name both match", () => {
    expect(toolAvailabilityNudge([{ role: "assistant", text: "goal_msg_read is not available here, so I skipped the inbox." }])).toContain("goal_msg_read")
  })

  test("a claim that goal_handoff_path is unavailable yields the reminder too", () => {
    const nudge = toolAvailabilityNudge([
      assistant("goal_handoff_path isn't available in this session, so I guessed the handoff path manually."),
    ])
    expect(nudge).toBeDefined()
    expect(nudge).toContain("goal_handoff_path")
    expect(nudge).toContain('search("goal_handoff_path")')
    expect(nudge).toContain("please use it")
  })

  test("ordinary prose about a tool that worked is not a claim", () => {
    expect(toolAvailabilityNudge([assistant("goal_reset_context worked; context is trimmed to the recap.")])).toBeUndefined()
  })

  test("a claim about a non-plugin tool is left alone", () => {
    expect(toolAvailabilityNudge([assistant("execute isn't declared in this session either.")])).toBeUndefined()
  })

  test("a retired goal_session_reports claim is not treated as a live plugin tool", () => {
    expect(toolAvailabilityNudge([assistant("goal_session_reports isn't available in this session.")])).toBeUndefined()
  })

  test("only the latest assistant turn counts, so an old claim stops nudging once superseded", () => {
    expect(
      toolAvailabilityNudge([
        assistant("goal_reset_context isn't available in this session's tool set."),
        assistant("Found it with search and reset the context."),
      ]),
    ).toBeUndefined()
  })

  test("user text alone never triggers the reminder", () => {
    expect(toolAvailabilityNudge([user("goal_reset_context isn't available?")])).toBeUndefined()
  })
})
