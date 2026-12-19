import { afterEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const HELPER = join(import.meta.dir, "..", "..", "packages", "coordinator", "bin", "opencode-sessions.sh")
const REGISTERED_URL = "http://registered.invalid"
const REGISTRATION_PASSWORD = "registration-secret"
const scratchDirs: string[] = []

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), "coordinator-opencode-security-"))
  scratchDirs.push(dir)
  const bin = join(dir, "bin")
  mkdirSync(bin, { recursive: true })
  const log = join(dir, "curl.log")
  const fakeCurl = join(bin, "curl")
  writeFileSync(fakeCurl, `#!/usr/bin/env bash
password=""
url=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -u) password="$2"; shift 2 ;;
    --max-time) shift 2 ;;
    -fsS) shift ;;
    http://*|https://*) url="$1"; shift ;;
    *) shift ;;
  esac
done
printf '%s\\t%s\\n' "$password" "$url" >> "$CURL_LOG"
expected="opencode:$GOOD_PASSWORD"
if [ "$password" != "$expected" ]; then exit 22; fi
case "$url" in
  "$GOOD_URL"/api/session/active) printf '%s' '{"data":{}}' ;;
  "$GOOD_URL"/api/session?*) printf '%s' '{"data":[],"cursor":{"next":null}}' ;;
  *) exit 22 ;;
esac
exit 0
`)
  chmodSync(fakeCurl, 0o755)
  return { dir, bin, log, xdg: join(dir, "xdg") }
}

function writeRegistration(xdg: string, url: string, password: string): void {
  mkdirSync(join(xdg, "opencode"), { recursive: true })
  writeFileSync(join(xdg, "opencode", "service.json"), JSON.stringify({ url, password }))
}

function runRoster(fixture: ReturnType<typeof makeFixture>, extraEnv: Record<string, string>) {
  const spawned = spawnSync("bash", ["-c", 'source "$1"; opencode_session_roster', "bash", HELPER], {
    encoding: "utf8",
    env: {
      PATH: `${fixture.bin}:${process.env.PATH ?? ""}`,
      HOME: join(fixture.dir, "home"),
      XDG_STATE_HOME: fixture.xdg,
      CURL_LOG: fixture.log,
      GOOD_URL: REGISTERED_URL,
      GOOD_PASSWORD: REGISTRATION_PASSWORD,
      ...extraEnv,
    },
  })
  expect(spawned.status, spawned.stderr).toBe(0)
  const log = readFileSync(fixture.log, "utf8").trim()
  const calls: Array<[string, string]> = log
    ? log.split("\n").map((line): [string, string] => {
        const [password = "", url = ""] = line.split("\t")
        return [password, url]
      })
    : []
  return { roster: JSON.parse(spawned.stdout), calls }
}

describe("opencode-sessions credential scoping", () => {
  for (const variable of ["OPENCODE_PASSWORD", "OPENCODE_SERVER_PASSWORD"] as const) {
    test(`${variable} is not forwarded to a registration with a different URL`, () => {
      const fixture = makeFixture()
      writeRegistration(fixture.xdg, REGISTERED_URL, REGISTRATION_PASSWORD)
      const { roster, calls } = runRoster(fixture, {
        OPENCODE_SERVER_URL: "http://explicit.invalid",
        [variable]: "explicit-secret",
      })
      expect(roster.available).toBe(true)
      expect(calls.some(([password, url]) =>
        url.startsWith(REGISTERED_URL) && password === `opencode:${REGISTRATION_PASSWORD}`,
      )).toBe(true)
      expect(calls.some(([password, url]) =>
        url.startsWith(REGISTERED_URL) && password === "opencode:explicit-secret",
      )).toBe(false)
    })
  }

  test("a registration keeps its own password even when its URL matches the explicit URL", () => {
    const fixture = makeFixture()
    writeRegistration(fixture.xdg, REGISTERED_URL, REGISTRATION_PASSWORD)
    const { roster, calls } = runRoster(fixture, {
      OPENCODE_SERVER_URL: REGISTERED_URL,
      OPENCODE_PASSWORD: "explicit-secret",
    })
    expect(roster.available).toBe(true)
    expect(calls[1]?.[0]).toBe(`opencode:${REGISTRATION_PASSWORD}`)
    expect(calls.slice(1).every(([password]) => password === `opencode:${REGISTRATION_PASSWORD}`)).toBe(true)
  })

  test("OPENCODE_SERVER_PASSWORD authenticates the exact explicit URL candidate", () => {
    const fixture = makeFixture()
    const { roster, calls } = runRoster(fixture, {
      OPENCODE_SERVER_URL: REGISTERED_URL,
      OPENCODE_SERVER_PASSWORD: REGISTRATION_PASSWORD,
    })
    expect(roster.available).toBe(true)
    expect(calls[0]?.[0]).toBe(`opencode:${REGISTRATION_PASSWORD}`)
    expect(calls[0]?.[1]).toBe(`${REGISTERED_URL}/api/session?limit=200`)
  })
})
