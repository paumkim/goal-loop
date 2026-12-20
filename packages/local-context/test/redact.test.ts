import { describe, expect, test } from "bun:test"
import { compileExtraPatterns, redactDeep, redactSecrets, REDACTED } from "../src/redact.ts"

describe("redactSecrets", () => {
  test("scrubs shell secrets in key=value form", () => {
    expect(redactSecrets("API_KEY=abc123 run")).not.toContain("abc123")
    expect(redactSecrets("PASSWORD=hunter2")).not.toContain("hunter2")
    expect(redactSecrets("export AWS_SECRET_ACCESS_KEY=xyzzy")).not.toContain("xyzzy")
    expect(redactSecrets("TOKEN=abc.def.ghi")).not.toContain("abc.def.ghi")
    expect(redactSecrets("--password hunter2")).not.toContain("hunter2")
    expect(redactSecrets("--token=abc123")).not.toContain("abc123")
    expect(redactSecrets("--api-key abc123")).not.toContain("abc123")
    expect(redactSecrets("client_secret=shhh")).not.toContain("shhh")
  })

  test("scrubs JSON string values under sensitive keys", () => {
    const json = JSON.stringify({ password: "hunter2", nested: { api_token: "abc" }, ok: "fine" })
    const out = redactSecrets(json)
    expect(out).not.toContain("hunter2")
    expect(out).not.toContain("abc")
    expect(out).toContain("fine")
    // A key whose words are separated by a space names the same field as its `_` form.
    expect(redactSecrets('{"api key": "supersecretvalue"}')).not.toContain("supersecretvalue")
  })

  test("scrubs single-quoted keys, as a Python repr or JS log prints them", () => {
    // The value side already accepted single quotes; the key side accepted only double quotes,
    // so a dict printed with repr() kept the secret verbatim.
    expect(redactSecrets("{'password': 'hunter2'}")).not.toContain("hunter2")
    expect(redactSecrets(`{'token': "abc123"}`)).not.toContain("abc123")
    expect(redactSecrets("{'db': {'passwd': 'hunter2'}}")).not.toContain("hunter2")
    // A space-joined name is one key inside single quotes too.
    expect(redactSecrets("{'api key': 'hunter3'}")).not.toContain("hunter3")
  })

  test("an escaped quote inside a quoted value does not end the value early", () => {
    // A single-quoted value keeps its escapes like the double-quoted one: the tail after \' is
    // still part of the secret and must not survive as a fragment.
    expect(redactSecrets("password='hun\\'ter2'")).not.toContain("ter2")
    expect(redactSecrets("{'password': 'hun\\'ter2'}")).not.toContain("ter2")
    // The double-quoted form already handled escapes; keep it pinned beside the single-quoted one.
    expect(redactSecrets('{"password": "hun\\"ter2"}')).not.toContain("ter2")
  })

  test("keeps `auth` whole-segment: `author` is not a secret key", () => {
    expect(redactSecrets("author: John Smith")).toBe("author: John Smith")
    expect(redactSecrets("auth: abc123")).not.toContain("abc123")
  })

  test("scrubs dotted key chains in free-form assignments", () => {
    expect(redactSecrets("auth.value: hunter2")).not.toContain("hunter2")
    expect(redactSecrets("key.value = hunter2")).not.toContain("hunter2")
    expect(redactSecrets("db.keys.value: hunter3")).not.toContain("hunter3")
    expect(redactSecrets("export auth.value=hunter2")).not.toContain("hunter2")
    expect(redactSecrets('{"auth.value": "hunter2"}')).not.toContain("hunter2")
    expect(redactSecrets("author.value: John Smith")).toBe("author.value: John Smith")
  })

  test("scrubs authorization headers", () => {
    expect(redactSecrets("Authorization: Bearer abc.def.ghi")).not.toContain("abc.def.ghi")
    expect(redactSecrets("authorization=Bearer abc123")).not.toContain("abc123")
    expect(redactSecrets("Bearer abcdef0123456789")).not.toContain("abcdef0123456789")
    expect(redactSecrets("Basic dXNlcjpwYXNz")).not.toContain("dXNlcjpwYXNz")
    // `token`/`Bot` are auth scheme words too: the scheme must not be taken as the secret.
    expect(redactSecrets("Authorization: token abc123")).not.toContain("abc123")
    expect(redactSecrets("Authorization: Bot abc123")).not.toContain("abc123")
  })

  test("scrubs cookie headers and assignments", () => {
    // Cookie values are session tokens under arbitrary names, so the whole header value goes,
    // not just the pair whose name happens to look sensitive.
    const header = redactSecrets("curl -H \"Cookie: session=abc123; sid=def456\"")
    expect(header).not.toContain("abc123")
    expect(header).not.toContain("def456")
    expect(redactSecrets("Set-Cookie: theme=dark; sessionid=xyz")).not.toContain("xyz")
    expect(redactSecrets("COOKIE=abc123")).not.toContain("abc123")
  })

  test("scrubs well-known token shapes", () => {
    expect(redactSecrets("sk-abcdef0123456789abcdef")).not.toContain("sk-abcdef0123456789abcdef")
    expect(redactSecrets("ghp_abcdef0123456789abcdef")).not.toContain("ghp_abcdef0123456789abcdef")
    expect(redactSecrets("github_pat_abcdef0123456789abcdef_0123")).not.toContain("github_pat_abcdef0123456789abcdef_0123")
    expect(redactSecrets("AKIAIOSFODNN7EXAMPLE")).not.toContain("AKIAIOSFODNN7EXAMPLE")
    expect(redactSecrets("xoxb-1234-5678-abcdef")).not.toContain("xoxb-1234-5678-abcdef")
    // Slack session tokens (the desktop app's client and cookie pair) share the xox prefix.
    const slackSession = "xoxc-" + "1234-5678-abcdef"
    expect(redactSecrets(slackSession)).not.toContain(slackSession)
    const slackCookie = "xoxd-" + "1234-5678-abcdef"
    expect(redactSecrets(slackCookie)).not.toContain(slackCookie)
    // Google OAuth access tokens are `ya29.` plus a base64url body.
    const googleOauth = "ya29." + "a".repeat(24)
    expect(redactSecrets(`google ${googleOauth} here`)).not.toContain(googleOauth)
    expect(redactSecrets("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFEMSsa_XYZ")).not.toContain("dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFEMSsa_XYZ")
    // Provider shapes the inventory used to miss: a leaked key is stored verbatim without these.
    const sendgrid = "SG." + "a".repeat(22) + "." + "b".repeat(43)
    expect(redactSecrets(`sendgrid ${sendgrid} here`)).not.toContain(sendgrid)
    const vault = "hvs." + "c".repeat(24)
    expect(redactSecrets(`vault ${vault} here`)).not.toContain(vault)
    const digitalocean = "dop_v1_" + "d".repeat(64)
    expect(redactSecrets(`do ${digitalocean} here`)).not.toContain(digitalocean)
  })

  test("scrubs provider token shapes pasted without a key name", () => {
    // A bare token in a command line or log line has no surrounding key name to lean on, so the
    // shape itself must be recognized or it is stored verbatim.
    const tokens = [
      "shpat_" + "a".repeat(24),
      "shpss_" + "b".repeat(24),
      "dckr_pat_" + "c".repeat(24),
      "pypi-" + "d".repeat(24),
      "lin_api_" + "e".repeat(24),
      "ATATT" + "f".repeat(24),
      "SK" + "0123456789abcdef".repeat(2),
    ]
    for (const token of tokens) expect(redactSecrets(`curl ${token} x`)).not.toContain(token)
  })

  test("scrubs Discord bot tokens but not ordinary dotted identifiers", () => {
    // Three dotted base64url segments: bot id (a snowflake's base64, leading M/N), timestamp, HMAC.
    const discord = ["M" + "a".repeat(24), "ABCDEF", "b".repeat(30)].join(".")
    expect(redactSecrets(`curl https://discord.com/api/webhooks/${discord}`)).not.toContain(discord)
    expect(redactSecrets(`echo ${discord}`)).not.toContain(discord)
    // The leading M/N and the segment lengths are the anchors: a dotted identifier, a short first
    // segment, a wrong first character, or a short later segment keeps its shape.
    for (const ordinary of [
      "Module.name.extension",
      ["M" + "a".repeat(10), "ABCDEF", "b".repeat(30)].join("."),
      ["X" + "a".repeat(24), "ABCDEF", "b".repeat(30)].join("."),
      ["M" + "a".repeat(24), "ABCDE", "b".repeat(30)].join("."),
      ["M" + "a".repeat(24), "ABCDEF", "b".repeat(20)].join("."),
    ]) expect(redactSecrets(ordinary)).toBe(ordinary)
  })

  test("scrubs capability tokens that have no key name beside them", () => {
    // These ride inside a URL or as a bare value, so only their shape can identify them.
    const telegram = "123456789:" + "A".repeat(35)
    expect(redactSecrets(`curl https://api.telegram.org/bot${telegram}/getMe`)).not.toContain(telegram)
    expect(redactSecrets(`echo ${telegram}`)).not.toContain(telegram)
    const slackWebhook = "hooks.slack.com/services/T01234567/B01234567/" + "a".repeat(24)
    expect(redactSecrets(`curl -X POST https://${slackWebhook}`)).not.toContain(slackWebhook)
    const stripeWebhook = "whsec_" + "b".repeat(32)
    expect(redactSecrets(`stripe listen --forward ${stripeWebhook}`)).not.toContain(stripeWebhook)
    // Anchors keep ordinary text intact: a short numeric prefix, a wrong host, a short body.
    for (const ordinary of [
      "12345678:short",
      "hooks.example.com/services/T01234567/B01234567/abc",
      "whsec_short",
    ]) expect(redactSecrets(ordinary)).toBe(ordinary)
  })

  test("scrubs Azure storage account keys in connection strings", () => {
    // `AccountKey=`/`SharedAccessKey=` carry the secret with no separator before `Key`, so the
    // ordinary sensitive-segment rules did not see them.
    const key = "A".repeat(40)
    const connection = `DefaultEndpointsProtocol=https;AccountName=acct;AccountKey=${key};EndpointSuffix=core.windows.net`
    expect(redactSecrets(connection)).not.toContain(key)
    expect(redactSecrets(`SharedAccessKey=${key}`)).not.toContain(key)
    const out = redactDeep({ AccountKey: key }) as Record<string, unknown>
    expect(out["AccountKey"]).toBe(REDACTED)
  })

  test("scrubs token shapes whose last character is a non-word character", () => {
    // A base64url body can end in `-`. A trailing `\b` then has no boundary before a space or the
    // end of the string: a fixed-length token survived whole, a variable-length one left its tail.
    const googleKey = "AIza" + "B".repeat(34) + "-"
    expect(redactSecrets(`see ${googleKey} here`)).not.toContain(googleKey)
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0." + "f".repeat(10) + "-"
    expect(redactSecrets(`bearer ${jwt} x`)).toBe("bearer [REDACTED] x")
    const slack = "xapp-" + "1A2B3C4D5E" + "-"
    expect(redactSecrets(`slack ${slack} x`)).toBe("slack [REDACTED] x")
    const skToken = "sk-" + "a".repeat(20) + "-"
    expect(redactSecrets(`curl ${skToken} x`)).toBe("curl [REDACTED] x")
  })

  test("scrubs PEM private key blocks", () => {
    const pem = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----"
    const out = redactSecrets(`key material: ${pem}`)
    expect(out).not.toContain("MIIEvQIBADANBg")
    expect(out).toContain(REDACTED)
  })

  test("scrubs PGP private key blocks, terminated or truncated", () => {
    // PGP is the one private-key form with a trailing word after `PRIVATE KEY`.
    const pgp = "-----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: x\n\nabc123\n-----END PGP PRIVATE KEY BLOCK-----"
    expect(redactSecrets(`key: ${pgp}`)).toBe(`key: ${REDACTED}`)
    expect(redactSecrets("-----BEGIN PGP PRIVATE KEY BLOCK-----\ntruncated-secret")).toBe(REDACTED)
  })

  test("scrubs Stripe keys and PEM blocks truncated before their END line", () => {
    // Stripe secret/restricted keys use `_`, not `-`, so the generic `sk-` shape missed them.
    const stripe = "sk_live_" + "51H8xQ2Jk3lMnOpQrStUv"
    expect(redactSecrets(`stripe ${stripe} x`)).not.toContain(stripe)
    expect(redactSecrets("rk_test_" + "51H8xQ2Jk3lMnOpQrStUv")).not.toContain("51H8xQ2Jk3lMnOpQrStUv")
    // A log truncated mid-key has no END line: the body must not survive for want of a terminator.
    const truncated = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmU"
    const out = redactSecrets(`error: ${truncated}`)
    expect(out).not.toContain("b3BlbnNzaC1rZXktdjEAAAAABG5vbmU")
    expect(out).toContain(REDACTED)
  })

  test("scrubs URL userinfo", () => {
    expect(redactSecrets("postgres://user:secret@host/db")).not.toContain("secret@")
    expect(redactSecrets("https://user:hunter2@example.com/x")).not.toContain("hunter2")
    // A redis-style URL carries the password with an empty user part; the user part is optional.
    const redisUrl = ["redis://", ":hunter3", "@host:6379"].join("")
    expect(redactSecrets(redisUrl)).not.toContain("hunter3")
    // A bare userinfo carries a token with no password at all: a PAT pasted before the @ of a URL.
    const bareUserinfo = ["https://", "hunter4", "@example.com/x"].join("")
    expect(redactSecrets(bareUserinfo)).not.toContain("hunter4")
    // A password containing an unencoded @: userinfo ends at the LAST @, so the tail after the
    // first one is still secret and must not survive as `@ss@`.
    const atInPassword = ["postgres://user:", "p@ss", "@db.example.com/app"].join("")
    expect(redactSecrets(atInPassword)).not.toContain("p@ss")
    expect(redactSecrets(atInPassword)).not.toContain("@ss@")
    // A protocol-relative URL has no scheme, only `//`, and still carries userinfo.
    const protocolRelative = ["//user:", "hunter5", "@host/path"].join("")
    expect(redactSecrets(protocolRelative)).not.toContain("hunter5")
  })

  test("applies extra configured patterns", () => {
    const extra = compileExtraPatterns(["MYCORP-[A-Z0-9]+"])
    expect(redactSecrets("value MYCORP-SECRET9", extra)).not.toContain("MYCORP-SECRET9")
  })

  test("invalid extra patterns are dropped, never throw", () => {
    expect(compileExtraPatterns(["("])).toEqual([])
    expect(redactSecrets("hello", compileExtraPatterns(["("]))).toBe("hello")
  })

  test("an invalid extra pattern is dropped but reports through onError", () => {
    // A dropped user pattern silently removes the redaction the user asked for, so the
    // failure must leave a trace even though the valid patterns still compile.
    const errors: unknown[] = []
    const compiled = compileExtraPatterns(["(", "MYCORP-[A-Z0-9]+"], (error) => errors.push(error))
    expect(compiled).toHaveLength(1)
    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toContain("Invalid regular expression")
  })

  test("valid extra patterns compile without reporting", () => {
    const errors: unknown[] = []
    expect(compileExtraPatterns(["MYCORP-[A-Z0-9]+"], (error) => errors.push(error))).toHaveLength(1)
    expect(errors).toEqual([])
  })

  test("a throwing onError hook cannot break pattern compilation", () => {
    const compiled = compileExtraPatterns(["(", "MYCORP-[A-Z0-9]+"], () => {
      throw new Error("reporter exploded")
    })
    expect(compiled).toHaveLength(1)
    expect(redactSecrets("value MYCORP-SECRET9", compiled)).not.toContain("MYCORP-SECRET9")
  })

  test("scrubs INI-style assignments with spaces around the equals sign", () => {
    // ~/.aws/credentials and INI configs write `key = value`, not `key=value`.
    expect(redactSecrets("aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY")).not.toContain("wJalrXUtnFEMI")
    expect(redactSecrets("password = hunter2")).not.toContain("hunter2")
    expect(redactSecrets("token = abc.def.ghi")).not.toContain("abc.def.ghi")
    // Spacing around the colon already worked; keep it pinned next to the equals form.
    expect(redactSecrets("client_secret : shhh")).not.toContain("shhh")
  })

  test("an assigned value runs to the end of the line", () => {
    // INI and YAML plain scalars keep spaces and punctuation, so the first token is not the value:
    // stopping there left the tail of the secret in the output.
    expect(redactSecrets("password = two words")).not.toContain("words")
    expect(redactSecrets("password: has;semi")).not.toContain("semi")
    expect(redactSecrets("password: hunter2, note")).not.toContain("hunter2")
    // Assignment operators beyond `=`: `:=` and `=>` are still one assignment.
    expect(redactSecrets("password := hunter2")).not.toContain("hunter2")
    expect(redactSecrets("password => hunter2")).not.toContain("hunter2")
  })

  test("a hyphenated key is not read as a short flag", () => {
    // `api-key` ends in `-key`, which the flag form matched as `-key = ...`: only the `=` was
    // redacted and the value survived. The flag needs a real left boundary.
    expect(redactSecrets("api-key = hunter2")).not.toContain("hunter2")
    expect(redactSecrets("secret-key: hunter2")).not.toContain("hunter2")
    // The real flag spellings still work.
    expect(redactSecrets("--api-key hunter2")).not.toContain("hunter2")
  })

  test("scrubs age secret keys", () => {
    const ageKey = "AGE-SECRET-KEY-1" + "Q".repeat(52)
    expect(redactSecrets(`key material ${ageKey} here`)).not.toContain(ageKey)
  })

  test("leaves ordinary text alone", () => {
    expect(redactSecrets("git commit -m 'fix bug'")).toBe("git commit -m 'fix bug'")
    expect(redactSecrets("ls -la /tmp")).toBe("ls -la /tmp")
  })
})

describe("redactDeep", () => {
  test("drops whole values under sensitive keys", () => {
    const out = redactDeep({ password: "hunter2", token: { nested: "x" }, safe: "ok" }) as Record<string, unknown>
    expect(out["password"]).toBe(REDACTED)
    expect(out["token"]).toBe(REDACTED)
    expect(out["safe"]).toBe("ok")
  })

  test("treats separator spellings of a sensitive key alike", () => {
    // `api key`, `api-key` and `api_key` are one field name; a space must not hide the value.
    const out = redactDeep({ "api key": "hunter3", "Auth-Token": "hunter4", author: "John" }) as Record<string, unknown>
    expect(out["api key"]).toBe(REDACTED)
    expect(out["Auth-Token"]).toBe(REDACTED)
    expect(out["author"]).toBe("John")
  })

  test("recurses arrays and strings", () => {
    const out = redactDeep(["PASSWORD=hunter2", { auth: "x" }]) as unknown[]
    expect(JSON.stringify(out)).not.toContain("hunter2")
    expect(JSON.stringify(out)).not.toContain('"x"')
  })
})
