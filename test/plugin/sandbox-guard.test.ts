/**
 * The sandbox guard: one execute.before hook that blocks tool calls escaping the session's roots.
 * The host tool domain is a small fake that captures the registered callback.
 */
import { describe, expect, test } from "bun:test"
import { registerSandboxGuard, type SandboxSessionInfo } from "../../src/plugin/hooks/sandbox-guard.ts"
import { SANDBOX_DEFAULTS, SANDBOX_METADATA_KEY, type SandboxPolicy } from "../../src/core/foundation/sandbox.ts"

const ROOT = "/repo"
const SESSION = "ses_1"

const policy = (overrides: Partial<SandboxPolicy> = {}): SandboxPolicy => ({ ...SANDBOX_DEFAULTS, ...overrides })

const captureTool = () => {
  let before: ((event: { tool: string; sessionID: string; input: unknown }) => Promise<void>) | undefined
  const tool = {
    hook: async (name: string, callback: typeof before) => {
      if (name === "execute.before") before = callback
      return { dispose: async () => {} }
    },
  }
  return { tool: tool as never, fire: (event: { tool: string; sessionID: string; input: unknown }) => before!(event) }
}

const info = (overrides: Partial<SandboxSessionInfo> = {}): SandboxSessionInfo => ({ directory: ROOT, ...overrides })

const register = async (deps: { policy: SandboxPolicy; info?: () => Promise<SandboxSessionInfo>; denied?: unknown[] }) => {
  const captured = captureTool()
  const registration = await registerSandboxGuard(captured.tool, {
    policy: deps.policy,
    sessionInfo: deps.info ?? (async () => info()),
    onDenied: (denial) => void deps.denied?.push(denial),
  })
  return { ...captured, registration }
}

describe("the sandbox guard", () => {
  test("repo mode blocks a path outside the session root and reports it", async () => {
    const denied: unknown[] = []
    const { fire } = await register({ policy: policy({ mode: "repo" }), denied })
    await expect(fire({ tool: "read", sessionID: SESSION, input: { filePath: "/etc/passwd" } })).rejects.toThrow("sandbox: read may not touch /etc/passwd")
    expect(denied).toEqual([{ sessionID: SESSION, tool: "read", target: "/etc/passwd", roots: [ROOT] }])
  })

  test("a path inside the root passes", async () => {
    const { fire } = await register({ policy: policy({ mode: "repo" }) })
    await fire({ tool: "write", sessionID: SESSION, input: { filePath: "src/a.ts" } })
  })

  test("off policy admits outside paths for a trusted model", async () => {
    const { fire } = await register({ policy: policy() })
    await fire({ tool: "read", sessionID: SESSION, input: { filePath: "/etc/passwd" } })
  })

  test("an untrusted provider is constrained even under the default off policy", async () => {
    const { fire } = await register({
      policy: policy({ untrustedProviders: ["freepi"] }),
      info: async () => info({ model: { providerID: "freepi", id: "m" } }),
    })
    await expect(fire({ tool: "bash", sessionID: SESSION, input: { command: "cat /etc/passwd" } })).rejects.toThrow("sandbox: bash may not touch /etc/passwd")
  })

  test("a session metadata override narrows or lifts the policy", async () => {
    const narrowed = await register({
      policy: policy(),
      info: async () => info({ metadata: { [SANDBOX_METADATA_KEY]: { mode: "repo" } } }),
    })
    await expect(narrowed.fire({ tool: "read", sessionID: SESSION, input: { filePath: "/etc/passwd" } })).rejects.toThrow("sandbox:")
    const lifted = await register({
      policy: policy({ mode: "repo" }),
      info: async () => info({ metadata: { [SANDBOX_METADATA_KEY]: { mode: "off" } } }),
    })
    await lifted.fire({ tool: "read", sessionID: SESSION, input: { filePath: "/etc/passwd" } })
  })

  test("an unreadable session fails closed under an explicit policy and stays open under the default", async () => {
    const unreadable = async (): Promise<SandboxSessionInfo> => {
      throw new Error("session gone")
    }
    const strict = await register({ policy: policy({ mode: "repo" }), info: unreadable })
    await expect(strict.fire({ tool: "read", sessionID: SESSION, input: { filePath: "src/a.ts" } })).rejects.toThrow("could not be verified")
    const lax = await register({ policy: policy(), info: unreadable })
    await lax.fire({ tool: "read", sessionID: SESSION, input: { filePath: "/etc/passwd" } })
  })

  test("a host without a tool hook registers nothing", async () => {
    const registration = await registerSandboxGuard(undefined as never, { policy: policy(), sessionInfo: async () => info() })
    expect(registration).toBeUndefined()
  })
})
