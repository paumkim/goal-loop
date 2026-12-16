import { describe, expect, test } from "bun:test"
import { detectLanguage, extractSymbols } from "../src/languages.ts"

describe("detectLanguage", () => {
  test("maps supported extensions", () => {
    expect(detectLanguage("src/a.ts")).toBe("typescript")
    expect(detectLanguage("src/a.mts")).toBe("typescript")
    expect(detectLanguage("src/a.cts")).toBe("typescript")
    expect(detectLanguage("pkg/b.py")).toBe("python")
    expect(detectLanguage("cmd/c.go")).toBe("go")
    expect(detectLanguage("lib/d.rs")).toBe("rust")
  })

  test("returns null for unknown or extensionless paths", () => {
    expect(detectLanguage("README.md")).toBeNull()
    expect(detectLanguage("Makefile")).toBeNull()
  })
})

describe("extractSymbols", () => {
  test("extracts top-level TypeScript declarations with line numbers", () => {
    const content = [
      "export function alpha() {}",
      "class Beta {}",
      "export interface Gamma {}",
      "export type Delta = string",
      "export const epsilon = 1",
    ].join("\n")
    expect(extractSymbols("typescript", "a.ts", content)).toEqual([
      { path: "a.ts", name: "alpha", kind: "function", line: 1 },
      { path: "a.ts", name: "Beta", kind: "class", line: 2 },
      { path: "a.ts", name: "Gamma", kind: "interface", line: 3 },
      { path: "a.ts", name: "Delta", kind: "type", line: 4 },
      { path: "a.ts", name: "epsilon", kind: "const", line: 5 },
    ])
  })

  test("extracts TypeScript generator functions in every modifier form", () => {
    const content = [
      "export function* range(limit: number) { yield 1 }",
      "async function* stream() { yield 1 }",
      "export default function* walk() {}",
      "function * spaced() {}",
      "function*compact() {}",
      "const generator = function* () {}",
      "function plain() {}",
    ].join("\n")
    expect(extractSymbols("typescript", "a.ts", content).map((symbol) => `${symbol.kind}:${symbol.name}@${symbol.line}`)).toEqual([
      "function:range@1",
      "function:stream@2",
      "function:walk@3",
      "function:spaced@4",
      "function:compact@5",
      "const:generator@6",
      "function:plain@7",
    ])
  })

  test("extracts annotated TypeScript consts and generic type aliases", () => {
    const content = [
      "export const epsilon: number = 1",
      "const zeta: string[] = []",
      "export type Pair<T, U> = [T, U]",
      "export type Result<T = string> = T",
    ].join("\n")
    expect(extractSymbols("typescript", "a.ts", content)).toEqual([
      { path: "a.ts", name: "epsilon", kind: "const", line: 1 },
      { path: "a.ts", name: "zeta", kind: "const", line: 2 },
      { path: "a.ts", name: "Pair", kind: "type", line: 3 },
      { path: "a.ts", name: "Result", kind: "type", line: 4 },
    ])
  })

  test("extracts uninitialized TypeScript let/var declarations, not consts", () => {
    const content = [
      "export let pending;",
      "let scheduled: number;",
      "var cache",
      "export var ready: boolean",
      "let scores: Map<string, number>;",
      "let first, second;",
      "let noted // still pending",
      "let assigned = 1;",
      "const fixed = 1",
      "const unfinished;",
    ].join("\n")
    expect(extractSymbols("typescript", "a.ts", content).map((symbol) => symbol.name)).toEqual([
      "pending",
      "scheduled",
      "cache",
      "ready",
      "scores",
      "first",
      "second",
      "noted",
      "assigned",
      "fixed",
    ])
  })

  test("extracts every declarator on a multi-declarator TypeScript line", () => {
    const content = [
      "export const one = 1, two = 2;",
      "let firstLine, secondLine;",
      "var third = 3, fourth",
      'const annotated: number = 1, label: string = "x";',
      "const calls = input.map((v: string) => v), picked = pick({ a: 1, b: 2 });",
      "let generic: Map<string, number>, boxed: Array<string>;",
      "declare const ambientOne: string, ambientTwo: number;",
      "let callback: (x: number, y: string) => void, plain: number;",
      'const quoted = "x,y;z", templated = `p,q`, after = 2;',
      "const good = 1, unfinished;",
    ].join("\n")
    expect(extractSymbols("typescript", "a.ts", content).map((symbol) => `${symbol.kind}:${symbol.name}@${symbol.line}`)).toEqual([
      "const:one@1",
      "const:two@1",
      "const:firstLine@2",
      "const:secondLine@2",
      "const:third@3",
      "const:fourth@3",
      "const:annotated@4",
      "const:label@4",
      "const:calls@5",
      "const:picked@5",
      "const:generic@6",
      "const:boxed@6",
      "const:ambientOne@7",
      "const:ambientTwo@7",
      "const:callback@8",
      "const:plain@8",
      "const:quoted@9",
      "const:templated@9",
      "const:after@9",
      "const:good@10",
    ])
  })

  test("extracts every binding of a destructuring TypeScript declarator", () => {
    const content = [
      "const { p } = obj, next = 2;",
      "const { p: renamed, q = fallback, ...rest } = obj;",
      "let [alpha, , beta = 2, ...tail] = arr, plain;",
      "const { a: { b, c }, d: [e] } = obj, after = 1;",
      "const good = 1, { mid } = obj, last = 2;",
      'const { "k-x": quotedKey, [exprKey]: computedKey, 7: numericKey } = obj;',
      "const { p = fallback, r = make({ inner: 1 }) } = obj, following = 3;",
      "const [first = pick(1, 2)] = arr;",
      "const { typed }: { typed: number } = obj;",
      "let { uninitialized }, alsoPending;",
      "const {} = obj, afterEmpty = 4;",
      "const { unfinished };",
    ].join("\n")
    expect(extractSymbols("typescript", "a.ts", content).map((symbol) => `${symbol.kind}:${symbol.name}@${symbol.line}`)).toEqual([
      "const:p@1",
      "const:next@1",
      "const:renamed@2",
      "const:q@2",
      "const:rest@2",
      "const:alpha@3",
      "const:beta@3",
      "const:tail@3",
      "const:plain@3",
      "const:b@4",
      "const:c@4",
      "const:e@4",
      "const:after@4",
      "const:good@5",
      "const:mid@5",
      "const:last@5",
      "const:quotedKey@6",
      "const:computedKey@6",
      "const:numericKey@6",
      "const:p@7",
      "const:r@7",
      "const:following@7",
      "const:first@8",
      "const:typed@9",
      "const:uninitialized@10",
      "const:alsoPending@10",
      "const:afterEmpty@11",
    ])
  })

  test("tolerates quoted, computed and malformed pattern entries", () => {
    const content = [
      'const { a = "x,y" } = obj, afterDouble = 1;',
      "const { b = 'x,y' } = obj, afterSingle = 2;",
      "const { c = `x,y` } = obj, afterTemplate = 3;",
      'const { ["d,e"]: quotedComputed } = obj, afterQuoted = 4;',
      "const { [/f,g/]: regexComputed } = obj, afterRegex = 5;",
      "const { h: 123 } = obj, afterNumericTarget = 6;",
      "const { { i } } = obj, afterNestedEntry = 7;",
      "const { @bad: j } = obj, afterMalformedKey = 8;",
      "const { k: l m } = obj, afterResync = 9;",
      'const { "unterminated } = obj, swallowed = 10;',
      "const { [unterminated } = obj, swallowedToo = 11;",
    ].join("\n")
    expect(extractSymbols("typescript", "a.ts", content).map((symbol) => `${symbol.kind}:${symbol.name}@${symbol.line}`)).toEqual([
      "const:a@1",
      "const:afterDouble@1",
      "const:b@2",
      "const:afterSingle@2",
      "const:c@3",
      "const:afterTemplate@3",
      "const:quotedComputed@4",
      "const:afterQuoted@4",
      "const:regexComputed@5",
      "const:afterRegex@5",
      "const:afterNumericTarget@6",
      "const:i@7",
      "const:afterNestedEntry@7",
      "const:afterMalformedKey@8",
      "const:l@9",
      "const:afterResync@9",
    ])
  })

  test("extracts declarators after regex-literal initializers and skips regex defaults", () => {
    const content = [
      "const pattern = /a,b/, other = 1;",
      "const re = /x,y;z/, after = 2;",
      "const cls = /[/,;]/, afterClass = 3;",
      "const escaped = /a\\/b,c/, afterEscaped = 4;",
      "let divided = total / count, afterDivision = 5;",
      "let stepped = index++ / 2, afterStep = 6;",
      "const flagged = /a,b/gi, afterFlags = 7;",
      "const { p = /a,b/ } = obj, next = 8;",
      "const [first = /x,y/] = arr, second = 9;",
      "const choose = ok ? /a,b/ : fallback, afterChoice = 10;",
      "const tested = !/a,b/.test(text), afterTest = 11;",
      "const called = fn(/a,b/), afterCall = 12;",
      "const viaReturn = (() => { return /a,b/; })(), afterReturn = 13;",
    ].join("\n")
    expect(extractSymbols("typescript", "a.ts", content).map((symbol) => `${symbol.kind}:${symbol.name}@${symbol.line}`)).toEqual([
      "const:pattern@1",
      "const:other@1",
      "const:re@2",
      "const:after@2",
      "const:cls@3",
      "const:afterClass@3",
      "const:escaped@4",
      "const:afterEscaped@4",
      "const:divided@5",
      "const:afterDivision@5",
      "const:stepped@6",
      "const:afterStep@6",
      "const:flagged@7",
      "const:afterFlags@7",
      "const:p@8",
      "const:next@8",
      "const:first@9",
      "const:second@9",
      "const:choose@10",
      "const:afterChoice@10",
      "const:tested@11",
      "const:afterTest@11",
      "const:called@12",
      "const:afterCall@12",
      "const:viaReturn@13",
      "const:afterReturn@13",
    ])
  })

  test("extracts ambient TypeScript declare declarations, including uninitialized consts", () => {
    const content = [
      "declare function ambient(): void;",
      "export declare function exportedAmbient(): void;",
      "declare class Widget {}",
      "export declare interface Shape { a: number }",
      "declare type Alias = string;",
      "declare enum Mode { A }",
      "declare const config: string;",
      "export declare const limit: number;",
      "declare let pending: string;",
      "export declare var cache: number;",
      "const unfinished;",
    ].join("\n")
    expect(extractSymbols("typescript", "a.d.ts", content).map((symbol) => `${symbol.kind}:${symbol.name}@${symbol.line}`)).toEqual([
      "function:ambient@1",
      "function:exportedAmbient@2",
      "class:Widget@3",
      "interface:Shape@4",
      "type:Alias@5",
      "enum:Mode@6",
      "const:config@7",
      "const:limit@8",
      "const:pending@9",
      "const:cache@10",
    ])
  })

  test("extracts TypeScript namespace declarations, including ambient and dotted ones", () => {
    const content = [
      "declare namespace Foo { export const x: number }",
      "export namespace Bar {}",
      "namespace Baz {}",
      "export declare namespace Qux {}",
      "declare namespace Outer.Inner {}",
      'declare module "foo" {}',
      "const namespace = 1;",
    ].join("\n")
    expect(extractSymbols("typescript", "a.d.ts", content).map((symbol) => `${symbol.kind}:${symbol.name}@${symbol.line}`)).toEqual([
      "namespace:Foo@1",
      "namespace:Bar@2",
      "namespace:Baz@3",
      "namespace:Qux@4",
      "namespace:Outer@5",
      "const:namespace@7",
    ])
  })

  test("extracts TypeScript variables annotated with object types containing semicolons", () => {
    const content = [
      "export const headings: { readonly line: number; readonly title: string }[] = []",
      "let candidates: { name: string; mtimeMs: number }[]",
      "const config: { host: string; port: number } = { host: \"h\", port: 1 }",
      "declare const limits: { reads: number; writes: number };",
      "export var cacheEntry: { key: string; value: number };",
      "let best: { name: string; stamp: string } | undefined",
      "let pair: { pair: [string, number]; flag: boolean }",
      "const broken: { a: string; b: number }",
    ].join("\n")
    expect(extractSymbols("typescript", "a.ts", content).map((symbol) => `${symbol.kind}:${symbol.name}@${symbol.line}`)).toEqual([
      "const:headings@1",
      "const:candidates@2",
      "const:config@3",
      "const:limits@4",
      "const:cacheEntry@5",
      "const:best@6",
      "const:pair@7",
    ])
  })

  test("extracts TypeScript type aliases with nested generic arguments", () => {
    const content = [
      "export type Lookup<T extends Map<string, number>> = T",
      "type Result<T = Array<string>> = T",
      "export type Deep<T extends Array<Map<string, number>>> = T",
      "declare type Ambient<K extends Map<string, number>> = K;",
      "type Triple<T extends Array<Map<string, Array<number>>>> = T",
      "type FnBound<T extends (x: number) => string> = T",
      "type FnReturnNested<T extends () => Array<Map<string, number>>> = T",
    ].join("\n")
    expect(extractSymbols("typescript", "a.ts", content).map((symbol) => `${symbol.kind}:${symbol.name}@${symbol.line}`)).toEqual([
      "type:Lookup@1",
      "type:Result@2",
      "type:Deep@3",
      "type:Ambient@4",
      "type:Triple@5",
      "type:FnBound@6",
      "type:FnReturnNested@7",
    ])
  })

  test("extracts TypeScript variables annotated with nested object types", () => {
    const content = [
      "const cfg: { server: { host: string }; port: number } = mk()",
      "export const limits: { quota: { reads: number; writes: number }; label: string } = mk()",
      "let nested: { a: { b: number }; c: string }",
      "declare const ambient: { a: { b: number }; c: string };",
    ].join("\n")
    expect(extractSymbols("typescript", "a.ts", content).map((symbol) => `${symbol.kind}:${symbol.name}@${symbol.line}`)).toEqual([
      "const:cfg@1",
      "const:limits@2",
      "const:nested@3",
      "const:ambient@4",
    ])
  })

  test("distinguishes Python module functions from methods by indentation", () => {
    const content = ["def top():", "    pass", "class Widget:", "    def render(self):", "        pass"].join("\n")
    expect(extractSymbols("python", "w.py", content).map((symbol) => `${symbol.kind}:${symbol.name}`)).toEqual([
      "function:top",
      "class:Widget",
      "method:render",
    ])
  })

  test("extracts Python module-level value declarations, not locals or comparisons", () => {
    const content = [
      "MAX_RETRIES = 3",
      "timeout: int = 5",
      "def top():",
      "    local = 1",
      "ready == True",
    ].join("\n")
    expect(extractSymbols("python", "w.py", content).map((symbol) => `${symbol.kind}:${symbol.name}`)).toEqual([
      "const:MAX_RETRIES",
      "const:timeout",
      "function:top",
    ])
  })

  test("extracts Go and Rust declarations", () => {
    const go = ["func Run(x int) {}", "type Server struct {}", "type Handler interface {}"].join("\n")
    expect(extractSymbols("go", "a.go", go).map((symbol) => `${symbol.kind}:${symbol.name}`)).toEqual([
      "function:Run",
      "struct:Server",
      "interface:Handler",
    ])
    const rust = ["pub async fn start() {}", "pub struct App {}", "trait Store {}"].join("\n")
    expect(extractSymbols("rust", "a.rs", rust).map((symbol) => `${symbol.kind}:${symbol.name}`)).toEqual([
      "function:start",
      "struct:App",
      "trait:Store",
    ])
  })

  test("extracts Go and Rust value and type-alias declarations", () => {
    const go = ["const MaxRetries = 3", "var DefaultTimeout = 5", "type Alias = string", "type Named string"].join("\n")
    expect(extractSymbols("go", "a.go", go).map((symbol) => `${symbol.kind}:${symbol.name}`)).toEqual([
      "const:MaxRetries",
      "const:DefaultTimeout",
      "type:Alias",
      "type:Named",
    ])
    const rust = [
      "pub const MAX: u32 = 3;",
      "static CACHE: u32 = 0;",
      "pub(crate) static mut COUNT: u32 = 0;",
    ].join("\n")
    expect(extractSymbols("rust", "a.rs", rust).map((symbol) => `${symbol.kind}:${symbol.name}`)).toEqual([
      "const:MAX",
      "const:CACHE",
      "const:COUNT",
    ])
  })

  test("extracts Rust declarations behind restricted visibility", () => {
    const rust = [
      "pub(crate) struct App {}",
      "pub(super) enum Mode { A }",
      "pub(in crate::inner) trait Store {}",
      "pub(crate) type Id = u32;",
    ].join("\n")
    expect(extractSymbols("rust", "a.rs", rust).map((symbol) => `${symbol.kind}:${symbol.name}`)).toEqual([
      "struct:App",
      "enum:Mode",
      "trait:Store",
      "type:Id",
    ])
  })

  test("extracts Rust module and union declarations behind restricted visibility", () => {
    const rust = [
      "mod plain;",
      "pub mod exported;",
      "pub(crate) mod restricted { fn inner() {} }",
      "pub(in crate::inner) mod scoped;",
      "union Raw { a: u32 }",
      "pub union PubRaw { b: u32 }",
    ].join("\n")
    expect(extractSymbols("rust", "a.rs", rust).map((symbol) => `${symbol.kind}:${symbol.name}`)).toEqual([
      "namespace:plain",
      "namespace:exported",
      "namespace:restricted",
      "namespace:scoped",
      "struct:Raw",
      "struct:PubRaw",
    ])
  })

  test("extracts TypeScript const enums, exported and ambient included", () => {
    const ts = ["const enum Dir { Up }", "export const enum Mode { On }", "declare const enum Flag { A }"].join("\n")
    expect(extractSymbols("typescript", "a.ts", ts).map((symbol) => `${symbol.kind}:${symbol.name}`)).toEqual([
      "enum:Dir",
      "enum:Mode",
      "enum:Flag",
    ])
  })

  test("extracts every name from Go grouped type, const and var blocks", () => {
    const go = [
      "type (",
      "\tServer struct {",
      "\t\tAddr string",
      "\t\tPort int",
      "\t}",
      "\tHandler interface {",
      "\t\tServe()",
      "\t}",
      "\tAlias = string",
      ")",
      "const (",
      "\tMaxRetries = 3",
      "\tDefaultTimeout int = 5",
      ")",
      "var (",
      "\tA, B = 1, 2",
      "\tCache map[string]int",
      ")",
      "func Run() {}",
    ].join("\n")
    expect(extractSymbols("go", "a.go", go).map((symbol) => `${symbol.kind}:${symbol.name}`)).toEqual([
      "struct:Server",
      "interface:Handler",
      "type:Alias",
      "const:MaxRetries",
      "const:DefaultTimeout",
      "const:A",
      "const:B",
      "const:Cache",
      "function:Run",
    ])
  })
})
