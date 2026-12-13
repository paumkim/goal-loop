/**
 * One clean `repo-map: ...` detail line for any thrown value. Never throws while reporting: a
 * hostile `stderr`/`message` getter or an unprintable value yields "[unprintable value]", so the
 * CLI's exit-2 one-line contract cannot be broken by the failure it is reporting. Local copy of
 * the never-throws helpers elsewhere because this package ships standalone.
 */
// execFileSync errors wrap git's stderr in a "Command failed:" message (with a
// stack when uncaught); surface git's own first line — e.g. "not a git
// repository" — stripped of its "fatal:" prefix, so every failure is one
// clean repo-map line.
export function errorMessage(error: unknown): string {
  try {
    const stderr = (error as { stderr?: unknown } | null)?.stderr
    const text = typeof stderr === "string" && stderr.trim() ? stderr : error instanceof Error ? String(error.message) : String(error)
    const lines = text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0)
    const detail = lines.find((line) => !line.startsWith("Command failed:")) ?? lines[0] ?? "unknown error"
    return detail.replace(/^fatal:\s*/, "")
  } catch {
    return "[unprintable value]"
  }
}
