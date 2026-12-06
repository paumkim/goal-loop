import { describe, expect, test } from "bun:test"
import { buildEvent } from "../src/watcher.ts"

/** A statSync-shaped failure carrying the errno code real fs errors carry. */
const errno = (code: string): Error => Object.assign(new Error(code), { code })

const fileStat = () => ({ isDirectory: () => false, mtimeMs: 1234, size: 42 })

describe("watcher stat classification", () => {
  test("a non-absence stat failure drops the event and reports once, instead of recording a delete", () => {
    const reported: unknown[] = []
    const failure = errno("EACCES")
    const event = buildEvent("/root/a.ts", "rename", "/root", undefined as never, [], (error) => {
      reported.push(error)
    }, () => {
      throw failure
    })
    expect(event).toBeNull()
    expect(reported).toEqual([failure])
  })

  test("ENOENT and ENOTDIR still prove absence and record a delete", () => {
    for (const code of ["ENOENT", "ENOTDIR"]) {
      const event = buildEvent("/root/a.ts", "change", "/root", undefined as never, [], undefined, () => {
        throw errno(code)
      })
      expect(event?.kind).toBe("delete")
    }
  })

  test("a successful stat keeps the create/change classification and metadata", () => {
    const created = buildEvent("/root/a.ts", "rename", "/root", undefined as never, [], undefined, fileStat)
    expect(created?.kind).toBe("create")
    const changed = buildEvent("/root/a.ts", "change", "/root", undefined as never, [], undefined, fileStat)
    expect(changed?.kind).toBe("change")
    expect(changed?.payload).toMatchObject({ size: 42 })
  })

  test("a directory stat stays silent noise", () => {
    const event = buildEvent("/root/sub", "rename", "/root", undefined as never, [], undefined, () => ({
      isDirectory: () => true,
      mtimeMs: 1,
      size: 0,
    }))
    expect(event).toBeNull()
  })

  test("a throwing stat-error reporter cannot break event building", () => {
    const build = () =>
      buildEvent("/root/a.ts", "rename", "/root", undefined as never, [], () => {
        throw new Error("reporter failed")
      }, () => {
        throw errno("EMFILE")
      })
    expect(build).not.toThrow()
    expect(build()).toBeNull()
  })
})
