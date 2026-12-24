import { Rpc } from "@opencode/plugin/rpc"

const sessionInput = {
  type: "object",
  properties: { sessionID: { type: "string" } },
  required: ["sessionID"],
  additionalProperties: false,
} as const

/**
 * Shared contract between the server plugin and clients (the bundled TUI, or any OpenCode client):
 * `client.rpc(GoalRpc).work({ sessionID })`, `client.rpc(GoalRpc).stop({ sessionID })`,
 * `client.rpc(GoalRpc).newTab({ sessionID, prompt })`, and live `notice` events.
 */
export const GoalRpc = Rpc.define({
  id: "goal",
  methods: {
    work: {
      input: sessionInput,
      output: {
        type: "object",
        properties: {
          work: {
            anyOf: [
              {
                type: "object",
                properties: {
                  armed: { type: "boolean" },
                  idleSinceMs: { type: "number" },
                  armedAtMs: { type: "number" },
                  reportSeen: { type: "boolean" },
                  blockedUntilMs: { type: "number" },
                  blocker: { type: "string" },
                },
                required: ["armed", "reportSeen"],
              },
              { type: "null" },
            ],
          },
        },
        required: ["work"],
      },
    },
    stop: {
      input: sessionInput,
      output: {
        type: "object",
        properties: { stopped: { type: "boolean" } },
        required: ["stopped"],
      },
    },
    newTab: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, prompt: { type: "string" } },
        required: ["sessionID", "prompt"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          tabID: { anyOf: [{ type: "string" }, { type: "null" }] },
          title: { type: "string" },
        },
        required: ["tabID", "title"],
      },
    },
  },
  events: {
    notice: {
      schema: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          kind: { type: "string" },
          level: { type: "string", enum: ["info", "success", "warning", "error"] },
          title: { type: "string" },
          message: { type: "string" },
        },
        required: ["sessionID", "kind", "level", "title", "message"],
      },
    },
    tab: {
      schema: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"],
      },
    },
  },
})
