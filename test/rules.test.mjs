import plugin, { staticOop, StaticDispatch, CheckedExceptionRules } from 'static-oop-for-aot'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import manifest from '../package.json' with {type:'json'}
import ts from 'typescript'
import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'

const cwd = fileURLToPath(new URL('../', import.meta.url))
const fileName = fileURLToPath(new URL('./sample.ts', import.meta.url))
const program = ts.createProgram([fileName], {
  strict: true,
  module: ts.ModuleKind.NodeNext,
  target: ts.ScriptTarget.ES2023,
  types: [],
  noEmit: true,
})
const file = program.getSourceFile(fileName)
const linter = new Linter({cwd})
const options = {
  parserOptions: { programs: [program] },
}
const messages = linter.verify(file.text, staticOop(options), fileName)
const select = (rule, result = messages) => result.filter(item => item.ruleId === 'static-oop/' + rule)
function lint(source, settings = {}) {
  return linter.verify(source, staticOop({ typed: false, ...settings }), 'sample.ts')
}

test('increment and decrement operators are rejected in every position', () => {
  const text = [
    'class C { public static f(limit: number): void {',
    '  let n: number = 0',
    '  n++',
    '  ++n',
    '  n--',
    '  --n',
    '  for (let i: number = 0; i < limit; i++) n += 1',
    '  for (let i: number = limit; i >= 0; i--) n -= 1',
    '  n += 1',
    '  n -= 1',
    '} }',
  ].join('\n')
  for (const settings of [{}, { rules: 'all' }]) {
    const result = lint(text, settings)
    assert.deepEqual(result.filter(m => m.ruleId === 'no-plusplus').map(m => [m.line, m.severity]),
      [[3, 2], [4, 2], [5, 2], [6, 2], [7, 2], [8, 2]])
  }
  assert.deepEqual(lint(text, { rules: { 'no-plusplus': false } }).filter(m => m.ruleId === 'no-plusplus'), [])
})

test('strict equality includes null checks and exported variables obey top-level restrictions', () => {
  const text = [
    'const local: number = 1',
    'export const exposed: number = 1',
    'class C { public static f(a: number, b: number): void {',
    '  if (a == b) return',
    '  if (a != b) return',
    '  if (a == null) return',
    '  if (a != null) return',
    '  if (a === b) return',
    '  if (a !== b) return',
    '} }',
  ].join('\n')
  for (const settings of [{}, { rules: 'all' }]) {
    const result = lint(text, settings)
    assert.deepEqual(result.filter(m => m.ruleId === 'eqeqeq').map(m => [m.line,m.severity]), [[4,2],[5,2],[6,2],[7,2]])
    assert.deepEqual(select('declarations',result).map(m => m.line), [1,2])
  }
})

test('non-null values reject every comparison operator with null and undefined on either side', () => {
  const comparisons = ['===', '!==', '==', '!=', '<', '<=', '>', '>='].flatMap(operator =>
    ['null', 'undefined'].flatMap(value => [`n ${operator} ${value}`, `${value} ${operator} n`]))
  const source = ['function check(n: number) {', ...comparisons, '}'].join('\n')
  const config = {parserOptions: {programs: [compileChecked(source)]}}
  const rule = 'no-redundant-null-check'
  const result = linter.verify(source, staticOop({...config, rules: {
    '@typescript-eslint/no-unnecessary-condition': false, eqeqeq: false,
  }}), fileName)
  assert.deepEqual(select(rule, result).map(d => [d.line, d.column, d.severity]),
    comparisons.map((_, i) => [i + 2, 1, 2]))
  const off = staticOop({...config, rules: {['static-oop/' + rule]: false}})
  assert.deepEqual(select(rule, linter.verify(source, off, fileName)), [])
  assert.deepEqual(lint(source, {rules: 'all'}).filter(d => d.fatal || d.ruleId === 'static-oop/' + rule), [])
})

test('null checks use flow types, generic constraints and the actual comparison operands', () => {
  const source = [
    'function check<T, S extends object>(raw: T, obj: S, input: unknown, data: any, map: ReadonlyMap<string, number>, text: string | null) {',
    '  raw === null',
    '  input !== undefined',
    '  data == null',
    '  obj !== null',
    '  const value = map.get("key")',
    '  if (typeof value === "undefined" || text === null) return',
    '  value === undefined',
    '  null !== text',
    '  "undefined" === typeof value',
    '  Object.is(text.length, void 0)',
    '  const same = Object.is',
    '  same(null, obj)',
    '  switch (value) { case undefined: break }',
    '  const missing = null',
    '  missing === obj',
    '  text === "undefined"',
    '  Object.is(map.get("key"), undefined)',
    '  value < text.length',
    '}',
    'function local(undefined: number, n: number, Object: { is(a: number, b: null): boolean }) {',
    '  n === undefined',
    '  Object.is(n, null)',
    '}',
  ].join('\n')
  const project = compileChecked(source)
  assert.deepEqual(ts.getPreEmitDiagnostics(project).map(d => d.messageText), [])
  const result = linter.verify(source, staticOop({parserOptions: {programs: [project]}}), fileName)
  assert.deepEqual(select('no-redundant-null-check', result).map(d => d.line), [5,8,9,10,11,13,14,16])
})

test('typeof rejects fixed matches and mismatches for every tag, operator and operand order', () => {
  const parameters = {
    object: 'Row', function: '() => void', string: 'string', number: 'number',
    boolean: 'boolean', bigint: 'bigint', symbol: 'symbol', undefined: 'undefined',
  }
  const args = Object.entries(parameters).map(([tag, type]) => `v_${tag}: ${type}`)
  const comparisons = Object.keys(parameters).flatMap(tag =>
    ['==', '===', '!=', '!=='].flatMap(op =>
      [tag, tag === 'string' ? 'object' : 'string'].flatMap(target =>
        [`typeof v_${tag} ${op} "${target}"`, `"${target}" ${op} (typeof v_${tag})`])))
  const source = ['interface Row { id: number }', `function check(${args.join(', ')}) {`,
    ...comparisons, '}'].join('\n')
  const result = linter.verify(source, staticOop({
    parserOptions: {programs: [compileChecked(source)]},
    rules: {'@typescript-eslint/no-unnecessary-condition': false, eqeqeq: false},
  }), fileName)
  assert.deepEqual(select('no-redundant-null-check', result).map(d => [d.line, d.column, d.severity]),
    comparisons.map((_, i) => [i + 3, 1, 2]))
})

test('typeof only rejects comparisons whose outcome is known at that use', () => {
  const source = [
    'class Row { id = 1 }',
    'function check<T, S extends "a" | "b">(raw: T, name: S, input: unknown, data: any,',
    '    row: Row | null, opt: Row | undefined, item: Row | string, fn: Row | (() => void),',
    '    values: readonly number[], label: string, key: string & { brand: true }) {',
    '  typeof raw === "string"',
    '  typeof input !== "object"',
    '  typeof data == "number"',
    '  typeof opt === "object"',
    '  typeof fn !== "function"',
    '  typeof fn === "object"',
    '  typeof row === "object"',
    '  typeof row !== "undefined"',
    '  typeof name === "string"',
    '  typeof item !== "boolean"',
    '  typeof values === "object"',
    '  typeof Row === "function"',
    '  typeof key === "string"',
    '  typeof values === label',
    '  label === "object"',
    '  if (typeof item === "string") {',
    '    typeof item !== "string"',
    '  } else {',
    '    const tag = "object"',
    '    tag == typeof item',
    '  }',
    '  if (typeof input === "function") typeof input !== "function"',
    '  if (typeof opt === "undefined") return',
    '  Object.is(typeof opt, "object")',
    '  switch (typeof opt) { case "object": break }',
    '}',
    'function constrained<T extends string | number>(value: T | undefined, input: unknown) {',
    '  typeof value === "string"',
    '  typeof value !== "undefined"',
    '  typeof value === "boolean"',
    '  if (input != null) {',
    '    typeof input === "string"',
    '    typeof input !== "undefined"',
    '  }',
    '  if (typeof input === "object") typeof input !== "object"',
    '}',
  ].join('\n')
  const result = linter.verify(source, staticOop({parserOptions: {programs: [compileChecked(source)]}}), fileName)
  assert.deepEqual(select('no-redundant-null-check', result).map(d => d.line),
    [11,12,13,14,15,16,17,21,24,26,28,29,34,37,39])
})

test('probing a member is reflection even when the null check rule is disabled', () => {
  const source = [
    'interface Row { readonly id: number; label?: string; run(): void }',
    'function probe(row: Row) {',
    '  typeof row.id === "undefined"',
    '  "undefined" !== typeof row.label',
    '  row.id !== undefined',
    '  typeof row.run === "function"',
    '}',
  ].join('\n')
  const parserOptions = {programs: [compileChecked(source)]}
  const verify = rules => linter.verify(source, staticOop({parserOptions, rules}), fileName)
  const all = verify('all')
  const disabled = verify({'static-oop/no-redundant-null-check': false})
  for (const result of [all, disabled, lint(source)])
    assert.deepEqual(select('no-reflection', result).map(d => d.line), [3,4,5,6])
  assert.deepEqual(select('no-redundant-null-check', all).map(d => d.line), [3,5,6])
  assert.deepEqual(select('no-redundant-null-check', disabled), [])
})

test('fully typed arrows forbid a duplicate binding type', () => {
  const allowed = 'const read = (): number => 1'
  const rejected = 'const read: () => number = (): number => 1'
  assert.deepEqual(select('no-redundant-arrow-type', lint(allowed)), [])
  assert.equal(select('no-redundant-arrow-type', lint(rejected)).length, 1)
})

test('field definite assignment bypasses initialization, including private fields and auto-accessors', () => {
  const source = [
    'class State {',
    '  value!: string',
    '  private readonly id!: number',
    '  #name!: string',
    '  static instance!: State',
    '  accessor title!: string',
    '  ready = !false',
    '  readonly label: string',
    '  constructor() { this.label = "ready" }',
    '}',
  ].join('\n')
  const result = lint(source)
  assert.deepEqual(result.filter(d => d.fatal), [])
  assert.deepEqual(select('no-type-assertion', result).map(d => d.line), [2, 3, 4, 5, 6])
  assert.deepEqual(select('no-type-assertion', lint(source, {rules: {'static-oop/no-type-assertion': false}})), [])
})

test('one flat config reports type, catch, throws, index and Option violations', () => {
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d => d.messageText), [])
  assert.deepEqual(messages.filter(d => d.fatal), [])
  assert.deepEqual(select('checked-exceptions').map(d => d.message), [
    '缺少覆盖 DetailError 的 @throws 声明。',
    '异常分支必须按具体派生类型到父类型排列。',
  ])
  assert.deepEqual(select('no-reflection'), [])
  assert.deepEqual(select('no-redundant-throws').map(d => d.message), [
    '多余的 @throws 声明 ReadError。',
    '多余的 @throws 声明 DetailError。',
    '多余的 @throws 声明 DetailError。',
  ])
  const first = select('checked-exceptions')[0]
  assert.equal(first.severity, 2)
  assert.ok(file.text.startsWith('missing()', file.getPositionOfLineAndCharacter(first.line-1, first.column-1)))
  assert.deepEqual(select('no-redundant-option').map(d => d.message),
    ['fixed','constant','name'].map(name => '字段 ' + name + ' 的所有写入均有值，移除 Option 包装。'))
  assert.deepEqual(select('no-redundant-nullable').map(d => d.message), ['字段 id 的所有写入均有值，移除可空标注。'])
  assert.deepEqual(select('list-subscript'), [])
  assert.ok(select('nominal-class').length > 0)
  assert.ok(select('catch-dispatch', lint('try { load() } catch (e) { throw e }')).length === 1)
})

test('missing and redundant throws can be switched independently', () => {
  for (const [off, on] of [['checked-exceptions', 'no-redundant-throws'], ['no-redundant-throws', 'checked-exceptions']]) {
    const result = linter.verify(file.text, staticOop({...options, rules: {['static-oop/' + off]: false}}), fileName)
    assert.deepEqual(select(off, result), [])
    assert.deepEqual(select(on, result), select(on))
  }
})

test('plugin metadata identifies the published rules', () => {
  const expected = {name:manifest.name, version:manifest.version}
  assert.deepEqual(plugin.meta, expected)
  const registration = plugin.configs.recommended.find(config => config.name === 'static-oop/plugins')
  assert.deepEqual(registration.plugins['static-oop'].meta, expected)
})

test('decorators are rejected, including former throws forms', () => {
  const source = [
    'class Service {',
    '  @raises(Failure) first() {}',
    '  @checked.throws(Failure) second() {}',
    '  /** @throws {Failure} */ third() {}',
    '  @other() fourth() {}',
    '}',
    '@raises(Failure) class Invalid {}',
    'class Multi { @checked.throws(First, Second) both() {} }',
    'class Local { @throws(First, Second) both() {} }',
    'function nested(raises) { class Hidden { @raises(Failure) run() {} } }',
  ].join('\n')
  const diagnostics = lint(source)
  assert.deepEqual(diagnostics.filter(item => item.fatal), [])
  assert.deepEqual(select('no-reflection', diagnostics).map(d => d.line), [2, 3, 5, 7, 8, 9, 10])
  const nested=lint('class C { @throws(Failure) run() {} }')
  assert.deepEqual(select('no-reflection',nested).map(d=>d.line),[1])
})

test('checked exceptions use every resolved package instance in one program', () => {
  const other = resolve(cwd, 'test/writer.ts')
  const definitions = resolve(cwd, 'test/local.d.ts')
  const sources = new Map([
    [fileName, "import { CheckedException } from 'static-oop-for-aot'"],
    [definitions, 'export declare class CheckedException extends Error {}\nexport declare class UncheckedException extends Error {}'],
    [other, [
      "import { CheckedException as Base, UncheckedException } from 'static-oop-for-aot'",
      'class Failure extends Base {}',
      'class Panic extends UncheckedException {}',
      'class CheckedException extends Error {}',
      'class Service {',
      '/** @throws {Failure} */',
      'read() { throw new Failure() }',
      '/** @throws {Panic} */',
      'panic() { throw new Panic() }',
      '/** @throws {CheckedException} */',
      'invalid() {}',
      'missing() { this.read() }',
      '}',
    ].join('\n')],
  ])
  const options = {...program.getCompilerOptions(), module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler}
  const host = ts.createCompilerHost(options)
  const load = host.getSourceFile
  host.getSourceFile = (path, ...args) => sources.has(resolve(path))
    ? ts.createSourceFile(path, sources.get(resolve(path)), ts.ScriptTarget.Latest, true)
    : load(path, ...args)
  host.resolveModuleNames = (names, from) => names.map(name =>
    resolve(from) === other ? { resolvedFileName: definitions, extension: ts.Extension.Dts }
      : ts.resolveModuleName(name, from, options, host).resolvedModule)
  const typed = ts.createProgram([fileName, other], options, host)
  const result = new CheckedExceptionRules(typed).check(typed.getSourceFile(other))
  assert.deepEqual(result.entries.map(item => item.message), [
    '@throws 的异常类必须继承 CheckedException 或 UncheckedException。',
    '缺少覆盖 Failure 的 @throws 声明。',
  ])
})

function compileChecked(source, file = fileName) {
  const settings = {...program.getCompilerOptions(), jsx: ts.JsxEmit.Preserve}
  const host = ts.createCompilerHost(settings)
  const load = host.getSourceFile
  host.getSourceFile = (path, ...args) => resolve(path) === file
    ? ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true) : load(path, ...args)
  return ts.createProgram([file], settings, host)
}

// § marks a test that must be true, ¤ a test that must be false.
function checkOptionFlow(cases) {
  const lines = ["import { Option as O } from 'static-oop-for-aot'", ...cases]
  const source = lines.join('\n').replace(/[§¤]/g, '')
  const project = compileChecked(source)
  assert.deepEqual(ts.getPreEmitDiagnostics(project).map(d => d.messageText), [])
  const parserOptions = {programs: [project]}
  const verify = rules => linter.verify(source, staticOop({parserOptions, rules}), fileName)
  const result = verify('all')
  assert.deepEqual(result.filter(d => d.fatal), [])
  const expected = lines.flatMap((line, index) => [...line.matchAll(/[§¤]/g)].map((mark, i) =>
    [index + 1, mark.index + 1 - i, 2, mark[0] === '§']))
  assert.deepEqual(select('no-redundant-option-check', result).map(d =>
    [d.line, d.column, d.severity, d.message.includes('true')]), expected)
  return verify
}

test('nested Option and repeated checks are independent typed errors', () => {
  const source = [
    "import { Option } from 'static-oop-for-aot'",
    'function f(x: Option<number>) {',
    '  if (x.isNone()) return',
    '  x.isSome()',
    '  return Option.Some(x)',
    '}',
  ].join('\n')
  const parserOptions = {programs: [compileChecked(source)]}
  const verify = rules => linter.verify(source, staticOop({parserOptions, rules}), fileName)
  const ids = ['no-nested-option', 'no-redundant-option-check']
  const defaults = verify()
  for (const [index, id] of ids.entries()) {
    assert.deepEqual(select(id, defaults).map(d => [d.line, d.severity]), [[5 - index, 2]])
    const disabled = verify({['static-oop/' + id]: false})
    assert.deepEqual(select(id, disabled), [])
    assert.deepEqual(select(ids[1 - index], disabled), select(ids[1 - index], defaults))
    assert.deepEqual(select(id, lint(source, {rules: 'all'})), [])
  }
})

test('Option guards narrow both branches, early exits, short circuits and aliases', () => {
  checkOptionFlow([
    'function branch<T>(x: O<T>, other: O<T>, flag: boolean) {',
    '  if (x.isSome()) { §x.isSome(); ¤x.isNone(); x.get(); other.isNone() }',
    '  else { ¤x.isSome(); §x.isNone() }',
    '  x.isSome(); x.isNone()',
    '  if (flag && x.isNone()) return',
    '  x.isSome()',
    '  if (!x.isSome() || flag) return',
    '  §(x).isSome(); ¤x["isNone"](); return x.value',
    '}',
    'function logic(x: O<number>) {',
    '  x.isSome() && ¤x.isNone()',
    '  x.isNone() || §x.isSome()',
    '  !x.isSome() && §x.isNone()',
    '  x.isSome() ? §x.isSome() : ¤x.isSome()',
    '  const ok = !x.isNone()',
    '  if (!ok) throw new Error()',
    '  const copy = x',
    '  return §copy.isSome() && ¤x.isNone()',
    '}',
    'function alias(x: O<string>) {',
    '  const {tag} = x',
    '  if (tag === "Some") return ¤x.isNone()',
    '  return §x.isNone()',
    '}',
    'function generic<T extends O<number>>(x: T) {',
    '  if (x.isNone()) return ¤x.isSome()',
    '  return §x.isSome()',
    '}',
    'function child(x: O<{child: O<number>}>) {',
    '  if (x.isNone()) return',
    '  if (x.value.child.isSome()) { §x.isSome(); ¤x.value.child.isNone(); x.value.child.get() }',
    '}',
    'function tags(x: O<number>) {',
    '  switch (x.tag) {',
    '    case "Some": return §x.isSome() && §"Some" === x.tag',
    '    default: return ¤x.isSome() || ¤x["tag"] !== "None"',
    '  }',
    '}',
    'function compare(x: O<number>) {',
    '  if (x.tag !== "Some") return ¤Object.is(x.tag, "Some")',
    '  switch (x.tag) { case §"Some": return x.get() }',
    '}',
  ])
})

test('Option narrowing follows live paths, assignment, receiver identity and capture', () => {
  checkOptionFlow([
    'interface Row { item: O<number> }',
    'declare function next(): O<number>',
    'function update(x: O<number>, y: O<number>, flag: boolean) {',
    '  if (x.isNone()) return',
    '  const saved = x',
    '  if (flag) x = y',
    '  x.isSome(); §saved.isSome()',
    '  if (y.isSome()) x = y; else x = saved',
    '  ¤x.isNone()',
    '  x = next(); x.isSome()',
    '  if (x.isSome()) return',
    '  §x.isNone()',
    '}',
    'function members(a: Row, b: Row, index: number, rows: Row[]) {',
    '  if (a.item.isSome()) {',
    '    §a["item"].isSome(); b.item.isSome()',
    '    a.item = next(); a.item.isNone()',
    '  }',
    '  if (a.item.isNone()) { a = b; a.item.isSome() }',
    '  if (rows[index].item.isSome()) { index = 1; rows[index].item.isNone() }',
    '  if (next().isSome()) next().isNone()',
    '}',
    'function capture(x: O<number>, a: Row) {',
    '  if (x.isNone() || a.item.isNone()) return',
    '  const f = () => x.isNone() || a.item.isNone()',
    '  { const x = next(); x.isNone() }',
    '  x = next(); return f',
    '}',
    'function stable(x: O<number>) {',
    '  if (x.isNone()) return',
    '  return () => §x.isSome()',
    '}',
    'function loops(x: O<number>, items: O<number>[], flag: boolean) {',
    '  for (const item of items) { if (item.isNone()) continue; §item.isSome() }',
    '  while (x.isNone()) { §x.isNone(); x = next() }',
    '  ¤x.isNone()',
    '  x = next()',
    '  while (x.isNone()) { if (flag) break; x = next() }',
    '  x.isNone()',
    '}',
    'function exits(x: O<number>, flag: boolean) {',
    '  if (flag) { if (x.isNone()) return } else if (!x.isSome()) throw new Error()',
    '  try { §x.isSome() } finally { x = next() }',
    '  x.isNone()',
    '}',
  ])
})

test('Option factories distinguish missing sentinels, mixed inputs and unrelated methods', () => {
  const verify = checkOptionFlow([
    'interface Some { readonly tag: "Some"; isSome(): boolean; isNone(): boolean }',
    'function fake(x: Some, dynamic: any) {',
    '  if (x.isSome()) { x.isNone(); return x.tag === "Some" }',
    '  dynamic.isNone()',
    '  O.P.Some(1).tag === "Some"',
    '}',
    'function generic<T, K extends keyof T>(a: T | null, b: T | undefined, c: T[K]) {',
    '  O.fromUndefined(a).isSome(); O.fromNull(b).isNone(); O.fromNullable(c).isSome()',
    '}',
    'function optional(x: O<number> | undefined) {',
    '  if (x?.isNone()) return §x.isNone()',
    '  return x?.isSome()',
    '}',
    'function indexed(x: O<number>, key: "isSome" | "isNone") {',
    '  if (x.isNone()) return',
    '  x[key]()',
    '  const fixed = "isSome"; return §x[fixed]()',
    '}',
    'function constrained<T extends string, U extends { id: number }>(s: T, n: U["id"]) {',
    '  §O.fromNullable(s).isSome(); ¤O.fromUndefined(n).isNone()',
    '}',
    'function indirect(x: O<number>, y: O<number>, flag: boolean) {',
    '  if (x.isNone() || y.isSome()) return',
    '  const mixed = flag ? x : y',
    '  mixed.isSome(); §x.isSome(); §y.isNone()',
    '}',
    'function factories<T>(x: T, n: number | null | undefined, flag: boolean) {',
    '  const full: O<number> = O.Some(0)',
    '  const empty = O.None<number>()',
    '  §full.isSome(); ¤empty.isSome(); §O.Some(null).isSome()',
    '  §O.fromNullable(null).isNone(); §O.fromUndefined(null).isSome()',
    '  ¤O.fromNull(undefined).isNone(); §O.fromUndefined(undefined).isNone()',
    '  ¤O.fromNull(null).isSome(); ¤O.fromNullable(0).isNone()',
    '  O.fromNullable(x).isNone(); O.fromNullable(n).isSome()',
    '  if (n != null) §O.fromNullable(n).isSome()',
    '  else §O.fromNullable(n).isNone()',
    '  const either = flag ? full : empty; either.isSome()',
    '  const same = flag ? O.None() : empty; §same.isNone()',
    '  O.fromPredicate(0, () => flag).isSome()',
    '}',
  ])
  const rule = 'no-redundant-option-check'
  assert.ok(select(rule, verify()).length > 0)
  const off = verify({'static-oop/no-redundant-option-check': false})
  assert.deepEqual(select(rule, off), [])
  assert.ok(select('no-redundant-option', off).length > 0)
  assert.ok(select(rule, verify({'static-oop/no-redundant-option': false})).length > 0)
})

test('Option flow agrees with TypeScript nullable flow at corresponding reads', () => {
  const bodies = [
    'if (present) probe',
    'if (absent) probe',
    'if (absent) return; probe',
    'if (!present) throw new Error(); probe',
    'if (absent) stop(); probe',
    'if (flag && absent) return; probe',
    'if (flag || absent) return; probe',
    'if (flag) { if (absent) return } else { if (!present) return } probe',
    'const ok = present; if (ok) probe',
    'let ok = present; if (ok) probe',
    'if (present) { if (flag) x = y; probe }',
    'if (present) { [x] = [y]; probe }',
    'if (present) { const read = () => probe; return read }',
    'if (present) { const read = () => probe; x = y; return read }',
    'while (absent) { x = y } probe',
    'while (absent) { if (flag) break; x = y } probe',
    'do { x = y } while (present); probe',
    'for (;;) { if (absent) continue; probe; break }',
    'try { if (absent) return } finally { probe }',
    'try { if (absent) return } catch { return } probe',
    'return present && probe',
    'return present || probe',
    'return absent ? flag : probe',
  ]
  const lines = ["import { Option } from 'static-oop-for-aot'", 'declare function stop(): never']
  for (const [i, body] of bodies.entries()) {
    for (const boxed of [false, true]) {
      const type = boxed ? 'Option<number>' : 'number | undefined'
      const code = body.replaceAll('present', boxed ? 'x.isSome()' : '(x !== undefined)')
        .replaceAll('absent', boxed ? 'x.isNone()' : '(x === undefined)')
        .replace('probe', boxed ? 'x.isSome()' : 'Boolean(x)')
      lines.push(`function f${i}_${boxed}(x: ${type}, y: ${type}, flag: boolean) { ${code} }`)
    }
  }
  const source = lines.join('\n')
  const project = compileChecked(source)
  assert.deepEqual(ts.getPreEmitDiagnostics(project).map(d => d.messageText), [])
  const checker = project.getTypeChecker()
  const expected = []
  const visit = node => {
    if (ts.isCallExpression(node) && node.expression.getText() === 'Boolean') {
      const type = checker.getTypeAtLocation(node.arguments[0])
      const line = node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line
      if (!type.isUnion()) expected.push([line + 2, type.flags === ts.TypeFlags.Number])
    }
    ts.forEachChild(node, visit)
  }
  visit(project.getSourceFile(fileName))
  const result = linter.verify(source, staticOop({parserOptions: {programs: [project]}}), fileName)
  assert.deepEqual(select('no-redundant-option-check', result).map(d =>
    [d.line, d.message.includes('true')]), expected)
})

test('nullable declarations require a path that can actually supply a missing value', () => {
  const source = [
    "import { Option as O } from 'static-oop-for-aot'",
    'function check(flag: boolean, input: string | null, data: O<string>) {',
    '  let both: string | null',
    '  if (flag) both = "a"; else both = "b"',
    '  let mixed: string | null = "a"',
    '  if (flag) mixed = null',
    '  const maybe: string | null = flag ? "a" : input',
    '  const narrowed: string | undefined = input === null ? "" : input',
    '  let later: string | undefined = "ok"',
    '  const clear = () => { later = undefined }',
    '  const initial: O<number> = O.Some(1)',
    '  let boxed: O<number> = initial',
    '  if (flag) boxed = O.fromNullable(0)',
    '  let changing: O<string> = O.Some("")',
    '  changing = flag ? O.None() : data',
    '  const opaque: O<string> = O.fromNullable(input)',
    '  let unset: string | undefined',
    '  if (flag) unset = "yes"',
    '  return unset',
    '}',
    'class State {',
    '  value: string | null = ""',
    '  optional?: string = ""',
    '  delayed?: string',
    '  set() { this["value"] = null; delete this.optional; this.delayed = "" }',
    '  constructor(readonly key: string | null = "") {}',
    '}',
    'interface Item { label: string | null; code?: number }',
    'const a: Item = { label: "A", code: 0 }',
    'const b: Item = { label: "B" }',
  ].join('\n')
  const project = compileChecked(source)
  assert.deepEqual(ts.getPreEmitDiagnostics(project).map(d => d.messageText), [])
  const config = { parserOptions: { programs: [project] } }
  const result = linter.verify(source, staticOop(config), fileName)
  assert.deepEqual(result.filter(d => d.fatal), [])
  assert.deepEqual(select('no-redundant-nullable', result).map(d => [d.line, d.severity]), [[3,2],[8,2],[28,2]])
  assert.deepEqual(select('no-redundant-option', result).map(d => [d.line, d.severity]), [[11,2],[12,2]])
  const disabled = linter.verify(source, staticOop({...config, rules: {'static-oop/no-redundant-nullable': false}}), fileName)
  assert.deepEqual(select('no-redundant-nullable', disabled), [])
  assert.deepEqual(select('no-redundant-option', disabled), select('no-redundant-option', result))
})

test('construction paths, generic inputs and bulk writes preserve possible absence', () => {
  const source = [
    "import { Option } from 'static-oop-for-aot'",
    'class Fields {',
    '  ready?: number',
    '  partial?: number',
    '  cleared: number | null = 0',
    '  constructor(flag: boolean) {',
    '    if (flag) this.ready = 1; else this.ready = 0',
    '    if (flag) return',
    '    this.partial = 2',
    '  }',
    '}',
    'function update<T, S extends string>(obj: Fields, input: T, key: S) {',
    '  Object.assign(obj, { ["cleared"]: null })',
    '  const maybe: T | null = input',
    '  const definite: S | null = key',
    '  const required = Option.fromUndefined(key)',
    '  const optional = Option.fromNullable(input)',
    '  let item: string | undefined = ""',
    '  ;[item] = [] as string[]',
    '  return [maybe, definite, required, optional, item]',
    '}',
  ].join('\n')
  const project = compileChecked(source)
  assert.deepEqual(ts.getPreEmitDiagnostics(project).map(d => d.messageText), [])
  const result = linter.verify(source, staticOop({parserOptions:{programs:[project]}}), fileName)
  assert.deepEqual(select('no-redundant-nullable', result).map(d => d.line), [3,15])
  assert.deepEqual(select('no-redundant-option', result).map(d => d.line), [16])
})

test('official JSDoc throws applies to every declarable member', () => {
  const members = ['run() {}', 'static run() {}', 'private run() {}', 'protected run() {}',
    '#run() {}', 'static #run() {}', 'async run() {}', '*run() {}', 'static async *run() {}',
    'get value() { return 1 }', 'set value(n: number) {}', 'constructor() {}',
    'abstract run(): void']
  const source = [
    "import { CheckedException as E } from 'static-oop-for-aot'",
    ...members.map((member, i) => 'abstract class A' + i + ' { /** @throws {E} */ ' + member + ' }'),
  ].join('\n')
  assert.deepEqual(ts.getPreEmitDiagnostics(compileChecked(source)).map(d => d.messageText), [])
  const result = linter.verify(source, staticOop({parserOptions: {programs: [compileChecked(source)]}}), fileName)
  assert.deepEqual(result.filter(d => d.ruleId === 'jsdoc/require-throws-type' || d.ruleId === 'jsdoc/no-undefined-types'), [])
})

function checkPropagation(source, expected, file = fileName) {
  const typed = compileChecked(source, file)
  assert.deepEqual(ts.getPreEmitDiagnostics(typed).map(d => d.messageText), [])
  const result = linter.verify(source, staticOop({parserOptions: {programs: [typed]}}), file)
  assert.deepEqual(result.filter(d => d.fatal), [])
  const lines = source.split('\n')
  assert.deepEqual(select('checked-exceptions', result).map(d => [lines[d.line-1].trim().split('(')[0], d.message]),
    expected.map(name => [name, '缺少覆盖 Failure 的 @throws 声明。']))
  assert.deepEqual(select('no-redundant-throws', result), [])
}

test('Option narrowing excludes only impossible paths from checked exceptions', () => {
  checkPropagation(`
    import { CheckedException, Option } from 'static-oop-for-aot'
    class Failure extends CheckedException {}
    function fail(): number { throw new Failure() }
    class Reader {
      absent(x: Option<number>) { if (x.isSome()) return; if (x.isSome()) fail() }
      present(x: Option<number>) { if (x.isNone()) return; if (x.isNone()) fail() }
      short(x: Option<number>) { return x.isSome() && x.isNone() && fail() }
      tag(x: Option<number>) { if (x.isNone()) return; return x.tag === "Some" ? x.get() : fail() }
      certain(x: Option<number>) { if (x.isNone()) return; if (x.isSome()) fail() }
      changed(x: Option<number>, y: Option<number>) { if (x.isNone()) return; x = y; if (x.isNone()) fail() }
      joined(x: Option<number>, flag: boolean) { if (flag && x.isNone()) return; if (x.isNone()) fail() }
    }
  `, ['certain', 'changed', 'joined'])
})

test('method contracts survive abstraction, overloads and concrete receiver narrowing', () => {
  checkPropagation(`
    import { CheckedException } from 'static-oop-for-aot'
    class Failure extends CheckedException {}
    function fail(): number { throw new Failure() }
    interface Port { read(): number }
    abstract class Base { abstract ping(): number }
    class Quiet extends Base { ping() { return 1 } }
    class Reader {
      read(): number
      read(key: string): number
      /** @throws {Failure} */ read(key = '') { return fail() }
      /** @throws {Failure} */ static read() { return fail() }
      /** @throws {Failure} */ static #hidden() { return fail() }
      /** @throws {Failure} */ static visible() { return this.#hidden() }
      /** @throws {Failure} */ async stream() { return fail() }
      /** @throws {Failure} */ *generator() { yield fail() }
    }
    class Safe implements Port { read() { return 1 } }
    interface Other { read(): number }
    const safe: Port = new Safe()
    const reader = new Reader()
    interface Factory { new(): Product }
    class Product { constructor() { fail() } }
    const factory: Factory = Product
    class Caller {
      throughInterface(x: Port) { x.read() }
      throughAbstract(x: Base) { x.ping() }
      direct() { reader.read() }
      unrelated(x: Other) { x.read() }
      safeInstance() { safe.read() }
      overload() { new Reader().read('file') }
      staticMethod() { Reader.visible() }
      staticReference() { const read = Reader.read; read() }
      async asyncMethod() { await new Reader().stream() }
      generator() { new Reader().generator().next() }
      construct() { new factory() }
      caught() { try { reader.read() } catch(e) { if (e instanceof Failure) return; else { throw e } } }
    }
  `, ['direct', 'overload', 'staticMethod',
      'staticReference', 'async asyncMethod', 'generator', 'construct'])
})

test('class definition, construction, access and deferred calls have distinct execution points', () => {
  checkPropagation(`
    import { CheckedException } from 'static-oop-for-aot'
    class Failure extends CheckedException {}
    function fail(): number { throw new Failure() }
    function defaults({x = fail()}: {x?: number}) { return x }
    function tag(strings: TemplateStringsArray) { fail() }
    class Values {
      static get value() { return fail() }
      static set value(n: number) { fail() }
      static action: () => number = () => fail()
      accessor counter = fail()
      get action(): () => number { return () => fail() }
    }
    class Parent { constructor() { fail() } }
    class Child extends Parent { constructor() { super() } }
    class ImplicitParent { value = fail() }
    class ImplicitChild extends ImplicitParent {}
    class Caller {
      staticInit() { class A { static x = fail() } }
      block() { class A { static { fail() } } }
      definition() { class A { x = fail() } }
      construct() { new Values() }
      explicitSuper() { new Child() }
      implicitConstruct() { new ImplicitParent() }
      implicitSuper() { new ImplicitChild() }
      getter() { return Values.value }
      setter() { Values.value = 1 }
      field() { Values.action() }
      saved(v: Values) { return v.action }
      invoked(v: Values) { v.action() }
      binding() { return fail.bind(undefined) }
      bound() { const run = fail.bind(undefined); run() }
      call() { fail.call(undefined) }
      apply() { fail.apply(undefined, []) }
      tagged() { tag\`input\` }
      defaultBinding() { defaults({}) }
    }
  `, ['staticInit', 'block', 'construct', 'explicitSuper', 'implicitConstruct', 'implicitSuper', 'getter', 'setter', 'field', 'invoked',
      'bound', 'call', 'apply', 'tagged', 'defaultBinding'])
})

test('TSX executes component bodies without invoking callbacks stored as properties', () => {
  checkPropagation(`
    import { CheckedException } from 'static-oop-for-aot'
    class Failure extends CheckedException {}
    function Fail(): never { throw new Failure() }
    function Save(props: {fn: () => void}) { return null }
    function Run(props: {fn: () => void}) { props.fn(); return null }
    function Destructure({fn}: {fn: () => void}) { fn(); return null }
    class View {
      render() { return <Fail /> }
      deferred() { return <Save fn={Fail} /> }
      invoke() { return <Run fn={Fail} /> }
      destructure() { return <Destructure fn={() => Fail()} /> }
      safe() { return <Run fn={() => 1} /> }
    }
  `, ['render', 'invoke', 'destructure'], resolve(cwd, 'test/view.tsx'))
})

test('array writes respect separate branches, early returns and closure invocation order', () => {
  const lines = [
    'class Cases {',
    '  partial(flag:boolean) { const a:number[]=[]; if(flag) a.push(1); a[1]=3 }',
    '  exclusive(flag:boolean) { const a=[1,2]; if(flag) a.length=0; else a[1]=3 }',
    '  delayed() { const a:number[]=[]; const fill=()=>a.push(1); a[1]=3; fill() }',
    '  called() { const a:number[]=[]; const fill=()=>a.push(1); fill(); a[1]=3 }',
    '  popped() { const a=[1]; a.pop(); a[1]=3 }',
    '  growth() { const a:number[]=[]; a.length+=4 }',
    '  valid(flag:boolean) { const a:number[]=[]; if(flag) a.push(1); else return; a[1]=3 }',
    '  union(flag:boolean) { const a=[1,2]; if(flag) a.pop(); else a.shift(); a[1]=3 }',
    '  short(flag:boolean) { const a:number[]=[]; flag && a.push(1); a[1]=3 }',
    '  shrink() { const a=[1,2]; a.length--; a[2]=3 }',
    '}',
  ]
  const source = lines.join('\n')
  const typed = compileChecked(source)
  assert.deepEqual(ts.getPreEmitDiagnostics(typed).map(d => d.code), [])
  const result = linter.verify(source, staticOop({parserOptions:{programs:[typed]}}), fileName)
  assert.deepEqual(select('list-subscript',result).map(d=>d.line),[2,4,6,7,10,11])
})

test('array layout after repeated mutations, switch exits and numeric resize operations', () => {
  const source = [
    'class Cases {',
    '  repeated() {const a=[1,2];for(let i=0;i<2;i++)a.pop();a[1]=3}',
    '  single() {const a=[1,2];for(let i=0;i<1;i++)a.pop();a[1]=3}',
    '  expand() {const a=[1];a.length*=4}',
    '  shrink() {const a=[1,2];a.length/=2;a[1]=4}',
    '  possible(k:number) {const a:number[]=[];switch(k){case 0:a.push(1);break;default:break}a[1]=3}',
    '  certain(k:number) {const a:number[]=[];switch(k){case 0:a.push(1);break;default:a.push(2)}a[1]=3}',
    '  fall(k:number) {const a:number[]=[];switch(k){case 0:case 1:a.push(1);break;default:return}a[1]=3}',
    '  shorten(a:number[]) {a.pop()}',
    '  afterCall() {const a=[1];this.shorten(a);a[1]=3}',
    '  zero() {const a=[1,2];for(let i=0;i<0;i++)a.pop();a[2]=1}',
    '  fixed() {const a=[1,2,3];for(let i=0;i<3;i++)a.length=2;a[2]=1}',
    '}',
  ].join('\n')
  const typed = compileChecked(source)
  assert.deepEqual(ts.getPreEmitDiagnostics(typed).map(d=>d.code),[])
  const messages = linter.verify(source,staticOop({parserOptions:{programs:[typed]}}),fileName)
  assert.deepEqual(select('list-subscript',messages).map(d=>d.line),[2,4,6,10])
})

test('arrays preserve dense writes and normal append through aliases', () => {
  const source = [
    'const xs: number[] = []',
    'xs[3] = 4',
    'xs[-1] = 4',
    'xs.length = 4',
    'const preset = new Array<number>(4)',
    'const holes = [1,,3]',
    'const ok: number[] = []',
    'ok.push(1)',
    'const alias = ok',
    'alias[1] = 2',
    'ok[0] = 3',
    'ok.length = 1',
    'alias[2] = 4',
  ].join('\n')
  const typed = compileChecked(source)
  assert.deepEqual(ts.getPreEmitDiagnostics(typed).map(d => d.code), [])
  const result = linter.verify(source, staticOop({parserOptions: {programs: [typed]}}), fileName)
  assert.deepEqual(select('list-subscript', result).map(d => d.line), [2,3,4,5,6,13])
})

test('reject unchecked dynamic data, reflection aliases and alternate assertions', () => {
  const source = [
    'const ops: ObjectConstructor = Object',
    'ops.keys({})',
    'const {entries} = ops',
    'const build = Function',
    'build("return 1")',
    'new Function("return 2")',
    'const count: number = JSON.parse("1")',
    'JSON.parse("{}").run()',
    'const literal = <number>1',
    'let pending!: number',
    'function local(Object: {keys():void}) { Object.keys() }',
    'const safe: unknown = JSON.parse("1")',
  ].join('\n')
  const typed = compileChecked(source)
  assert.deepEqual(ts.getPreEmitDiagnostics(typed).map(d => d.code), [])
  const result = linter.verify(source, staticOop({rules: 'all', parserOptions: {programs: [typed]}}), fileName)
  assert.deepEqual(result.filter(d => d.fatal), [])
  assert.deepEqual(select('no-reflection', result).map(d => d.line), [2,3,5,6])
  assert.deepEqual(select('no-type-assertion', result).map(d => d.line), [9,10])
  assert.deepEqual(result.filter(d => d.ruleId === '@typescript-eslint/no-unsafe-assignment').map(d => d.line), [7])
  assert.deepEqual(result.filter(d => d.ruleId === '@typescript-eslint/no-unsafe-call').map(d => d.line), [8])
})

test('tuple index and array iteration propagate only the callbacks invoked', () => {
  checkPropagation(`
    import { CheckedException } from 'static-oop-for-aot'
    class Failure extends CheckedException {}
    class Jobs {
      /** @throws {Failure} */ static fail() { throw new Failure() }
      static safe() {}
    }
    const jobs: readonly [() => void, () => void] = [Jobs.safe, Jobs.fail]
    class Caller {
      selected() { jobs[1]() }
      safe() { jobs[0]() }
      loop() { for (const job of jobs) job() }
      stored() { for (const job of jobs) return job }
      /** @throws {Failure} */ valid() { jobs[1]() }
    }
  `, ['selected', 'loop'])
})

test('propagate invoked array elements across forwarding, spreading and array iteration', () => {
  checkPropagation(`
    import { CheckedException } from 'static-oop-for-aot'
    class Failure extends CheckedException {}
    class Work {
      /** @throws {Failure} */ static fail(): void { throw new Failure() }
      static safe(): void {}
      static runAll(jobs: readonly (() => void)[]) { for (const job of jobs) job() }
      static first(jobs: readonly (() => void)[]) { jobs[0]() }
      static forward(jobs: readonly (() => void)[]) { Work.runAll(jobs) }
      static loop(jobs: readonly (() => void)[]) { jobs.forEach(fn => fn()) }
    }
    const list: readonly [()=>void,()=>void] = [Work.safe,Work.fail]
    class Cases {
      forward() { Work.forward([Work.fail]) }
      spread() { const jobs = [Work.safe, ...list]; jobs[2]() }
      selected() { Work.first(list) }
      spreadSafe() { const jobs = [...list]; jobs[0]() }
      save() { list.forEach(fn => { const saved = fn }) }
      invoke() { list.forEach(fn => fn()) }
      indirect() { Work.loop(list) }
      caught() { try { Work.runAll(list) } catch(e) { if(e instanceof Failure) return; else {throw e} } }
      /** @throws {Failure} */ declared() { Work.loop(list) }
    }
  `, ['forward','spread','invoke','indirect'])
})

test('storage, replacement and iteration apply the callback active at the use site', () => {
  checkPropagation(`
    import { CheckedException } from 'static-oop-for-aot'
    class Failure extends CheckedException {}
    class Jobs {
      /** @throws {Failure} */ static fail():void {throw new Failure()}
      static ok():void {}
    }
    class Cases {
      save() {const a:(()=>void)[]=[];a.push(Jobs.fail)}
      byKey() {const map=new Map<string,()=>void>();map.set("k",Jobs.fail)}
      readKey() {const map=new Map<string,()=>void>();map.set("k",Jobs.fail);map.get("k")?.()}
      safeKey() {const map=new Map<string,()=>void>();map.set("k",Jobs.fail);map.set("k",Jobs.ok);map.get("k")?.()}
      otherKey() {const map=new Map<string,()=>void>();map.set("x",Jobs.fail);map.get("y")?.()}
      later() {const a:(()=>void)[]=[];a.push(Jobs.fail);for(const fn of a)fn()}
      replace() {const a=[Jobs.ok];a[0]=Jobs.fail;for(const fn of a)fn()}
      clear() {const a=[Jobs.fail];a[0]=Jobs.ok;for(const fn of a)fn()}
      remove() {const a=[Jobs.fail];a.pop();for(const fn of a)fn()}
      copy() {const a=[Jobs.fail];const b=a.slice();for(const fn of b)fn()}
      selected() {const a=[Jobs.ok,Jobs.fail];a.slice(0,1).forEach(fn=>fn())}
      choose(flag:boolean) {const a=flag?[Jobs.fail]:[Jobs.ok];for(const fn of a)fn()}
      map() {const a=[Jobs.fail];a.map(fn=>fn())}
      some() {const a=[Jobs.fail];a.some(fn=>{fn();return true})}
      keep() {const a=[Jobs.fail];a.map(fn=>fn)}
    }
  `, ['readKey','later','replace','copy','choose','map','some'])
})

test('abstract methods and interface implementations keep exception contracts continuous', () => {
  const source = `
    import { CheckedException } from 'static-oop-for-aot'
    class Failure extends CheckedException {}
    interface Port { read(): number }
    abstract class Base { abstract read(): number }
    class WidenedPort implements Port {
      /** @throws {Failure} */ read(): number { throw new Failure() }
    }
    class WidenedAbstract extends Base {
      /** @throws {Failure} */ read(): number { throw new Failure() }
    }
    class Narrowed extends Base {
      read(): number { return 1 }
    }
    class Literal {
      port(): Port { return { read(): number { throw new Failure() } } }
    }
    class Caller {
      throughAbstract(x: Base): number { return x.read() }
      throughInterface(x: Port): number { return x.read() }
    }
  `
  const typed = compileChecked(source)
  assert.deepEqual(ts.getPreEmitDiagnostics(typed).map(d => d.code), [])
  const result = linter.verify(source, staticOop({parserOptions:{programs:[typed]}}), fileName)
  assert.deepEqual(select('checked-exceptions', result).map(d => d.message), [
    '重写方法 read 不能新增基类或接口未声明的受检异常 Failure。',
    '重写方法 read 不能新增基类或接口未声明的受检异常 Failure。',
    '重写方法 read 不能新增基类或接口未声明的受检异常 Failure。',
  ])
  assert.deepEqual(select('no-redundant-throws', result), [])
})

test('JSDoc throws on interfaces and abstract methods publish a continuous contract', () => {
  const source = `
    import { CheckedException } from 'static-oop-for-aot'
    class Failure extends CheckedException {}
    class Detail extends Failure {}
    interface Port {
      /** @throws {Failure} */
      read(): number
    }
    abstract class Base {
      /** @throws {Failure} */
      abstract read(): number
    }
    class FilePort implements Port {
      /** @throws {Failure} */ read(): number { throw new Failure() }
    }
    class NarrowPort implements Port {
      /** @throws {Detail} */ read(): number { throw new Detail() }
    }
    class WidePort implements Port {
      /** @throws {Failure} */ read(): number { throw new Failure() }
    }
    class QuietPort implements Port {
      read(): number { return 1 }
    }
    class Child extends Base {
      /** @throws {Detail} */ read(): number { throw new Detail() }
    }
    class Caller {
      /** @throws {Failure} */ throughInterface(x: Port): number { return x.read() }
      /** @throws {Failure} */ throughAbstract(x: Base): number { return x.read() }
      missed(x: Port): number { return x.read() }
    }
  `
  const typed = compileChecked(source)
  assert.deepEqual(ts.getPreEmitDiagnostics(typed).map(d => d.code), [])
  const result = linter.verify(source, staticOop({parserOptions:{programs:[typed]}}), fileName)
  const lines = source.split('\n')
  assert.deepEqual(select('checked-exceptions', result).map(d => [lines[d.line-1].trim(), d.message]), [
    ['missed(x: Port): number { return x.read() }', '缺少覆盖 Failure 的 @throws 声明。'],
  ])
  assert.deepEqual(select('no-redundant-throws', result), [])
})

test('JSDoc throws rejects import types and unused imports stay used', () => {
  const banned = `
    import { CheckedException } from 'static-oop-for-aot'
    interface Port {
      /** @throws {import('static-oop-for-aot').CheckedException} */
      read(): number
    }
    export class Keep {
      value(): typeof CheckedException { return CheckedException }
    }
  `
  const typedBanned = compileChecked(banned)
  const bannedResult = linter.verify(banned, staticOop({parserOptions:{programs:[typedBanned]}}), fileName)
  assert.equal(select('checked-exceptions', bannedResult).some(d => d.message.includes('已导入或声明')), true)
  assert.equal(select('closed-world', bannedResult).length > 0, true)

  const source = `
    import { CheckedException } from 'static-oop-for-aot'
    interface Port {
      /** @throws {CheckedException} */
      read(): number
    }
    export class Caller {
      missed(x: Port): number { return x.read() }
    }
  `
  const options = {...program.getCompilerOptions(), noUnusedLocals: true, verbatimModuleSyntax: true}
  const host = ts.createCompilerHost(options)
  const load = host.getSourceFile
  host.getSourceFile = (path, ...args) => resolve(path) === fileName
    ? ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true) : load(path, ...args)
  const typed = ts.createProgram([fileName], options, host)
  const unused = ts.getPreEmitDiagnostics(typed).filter(d => d.code === 6133 || d.code === 6196 || d.code === 6192)
  assert.equal(unused.some(d => ts.flattenDiagnosticMessageText(d.messageText, ' ').includes('CheckedException')), true)
  assert.equal(unused.filter(d => !CheckedExceptionRules.unused(d)).some(d => ts.flattenDiagnosticMessageText(d.messageText, ' ').includes('CheckedException')), false)
  const result = linter.verify(source, staticOop({parserOptions:{programs:[typed]}}), fileName)
  assert.deepEqual(result.filter(d => d.ruleId === '@typescript-eslint/no-unused-vars' && d.message.includes('CheckedException')), [])
  assert.deepEqual(result.filter(d => d.ruleId === 'jsdoc/no-undefined-types'), [])
  const missing = linter.verify('/** @throws {Missing} */ class C { read() {} }', staticOop({typed:false}), 'sample.ts')
  assert.equal(missing.some(d => d.ruleId === 'jsdoc/no-undefined-types'), true)
  const untyped = linter.verify('/** @throws */ class C { read() {} }', staticOop({typed:false}), 'sample.ts')
  assert.equal(untyped.some(d => d.ruleId === 'jsdoc/require-throws-type'), true)
})

test('default TS and TSX checks count JSDoc references per imported name', () => {
  const source = [
    "import type { CheckedException, UncheckedException, Option } from 'static-oop-for-aot'",
    'export interface Port {',
    '  /** @throws {CheckedException} */',
    '  read(): void',
    '  /** @returns {Option<number>} */',
    '  value(): void',
    '  /** @returns {MissingType} */',
    '  missing(): number',
    '}',
  ].join('\n')
  const rule = '@typescript-eslint/no-unused-vars'
  for (const file of [fileName, fileName + 'x']) {
    const parserOptions = {programs: [compileChecked(source, file)]}
    const result = linter.verify(source, staticOop({parserOptions}), file)
    assert.deepEqual(result.map(d => [d.ruleId, d.line, d.severity]), [
      [rule, 1, 2],
      ['jsdoc/no-undefined-types', 7, 2],
    ])
    assert.equal(source.slice(result[0].column - 1, result[0].endColumn - 1), 'UncheckedException')
    const disabled = staticOop({parserOptions, rules: {[rule]: false}})
    assert.deepEqual(linter.verify(source, disabled, file).map(d => d.ruleId), ['jsdoc/no-undefined-types'])
  }
})

test('concrete base methods restrict instance and static override exceptions', () => {
  const source = `
    import { CheckedException } from 'static-oop-for-aot'
    class Failure extends CheckedException {}
    class Detail extends Failure {}
    class Base {
      read() {}
      /** @throws {Detail} */ static write() { throw new Detail() }
      /** @throws {Failure} */ allow() { throw new Failure() }
    }
    class Child extends Base {
      /** @throws {Failure} */ override read() { throw new Failure() }
      /** @throws {Failure} */ static override write() { throw new Failure() }
      /** @throws {Detail} */ override allow() { throw new Detail() }
    }
  `
  const typed = compileChecked(source)
  assert.deepEqual(ts.getPreEmitDiagnostics(typed).map(d => d.code), [])
  const result = linter.verify(source, staticOop({parserOptions:{programs:[typed]}}), fileName)
  assert.deepEqual(select('checked-exceptions',result).map(d => d.line), [11,12])
  assert.deepEqual(select('no-redundant-throws',result), [])
})

test('assigned and destructured callbacks retain the target at invocation', () => {
  checkPropagation(`
    import { CheckedException } from 'static-oop-for-aot'
    class Failure extends CheckedException {}
    function fail(): void { throw new Failure() }
    class Stored {
      readonly job: () => void
      constructor(fn: () => void) { this.job = fn }
      invoke() { this.job() }
    }
    const task = new Stored(fail)
    const other = new Stored(() => {})
    class Caller {
      stored() { task.invoke() }
      safe() { other.invoke() }
      renamed() { const {job: execute} = task; execute() }
      array() { const [run] = [fail]; run() }
      assignment() { let fn: () => void; fn = fail; fn() }
      replaced() { let fn: () => void = fail; fn = () => {}; fn() }
      conditional(flag: boolean) { let fn: () => void = () => {}; if (flag) fn = fail; fn() }
      future() { let fn: () => void = () => {}; fn(); fn = fail }
    }
  `, ['stored', 'renamed', 'array', 'assignment', 'conditional'])
})

test('getter reads, callback properties and call signatures preserve effects through bindings', () => {
  checkPropagation(`
    import { CheckedException } from 'static-oop-for-aot'
    class Failure extends CheckedException {}
    function fail(): never { throw new Failure() }
    interface Callback { (): void }
    function call(fn: Callback) { fn() }
    function run(p: {fn: Callback}) { p.fn() }
    function save(p: {fn: Callback}) { return p.fn }
    class Value { get value(): number { return fail() } }
    class Caller {
      read(v: Value) { const {value: n} = v; return n }
      inline() { run({fn: () => fail()}) }
      named() { const fn = fail; run({fn}) }
      delayed() { save({fn: fail}) }
      execute() { save({fn: fail})() }
      throughCall() { call(fail) }
      safe() { call(() => 0) }
    }
  `, ['read', 'inline', 'named', 'execute', 'throughCall'])
})

test('inferred exceptions follow execution across files and stop at catches and method contracts', () => {
  const provider = `
    import { CheckedException } from 'static-oop-for-aot'
    export class Failure extends CheckedException {}
    export class WriteFailure extends CheckedException {}
    export function read(): number { throw new Failure() }
    export const load: () => number = () => read()
    export function run(fn: () => void) { fn() }
    export function forward(fn: () => void) { run(fn) }
    export function defer(fn: () => void): () => void { return () => fn() }
    export function consume(fn: () => void) {
      try { fn() } catch (e) { if (e instanceof Failure) return; else { throw e } }
    }
    export function recursive(n: number): number { return n ? recursive(n-1) : read() }
    export function defaults(value = read()) { return value }
    export class Task {
      get value() { return read() }
      set value(v: number) { throw new WriteFailure() }
      /** @throws {Failure} */ static execute() { read() }
      static run(fn: () => void) { fn() }
    }
    export class Init { x = read() }
    export class Base { constructor() { read() } }
    export class Derived extends Base {}
    export class Scheduled {
      constructor(private readonly fn: () => void) {}
      run() { this.fn() }
    }
  `
  const consumer = `
    import { Failure, read, load as alias, forward, consume, defer, recursive, defaults, Task, Init, Derived, Scheduled } from './sample.js'
    const task = new Task()
    const delayed = defer(alias)
    const job = new Scheduled(alias)
    const safeJob = new Scheduled(() => 1)
    const object = { invoke() { read() } }
    class Caller {
      arrow() { const job: () => number = () => alias(); job() }
      iife() { (function () { read() })() }
      direct() { object.invoke() }
      forwarded() { forward(() => read()) }
      method() { Task.run(Task.execute) }
      external() { [1].forEach(() => read()) }
      saved() { defer(() => read()) }
      later() { delayed() }
      stored() { job.run() }
      separate() { safeJob.run() }
      immediate() { new Scheduled(() => read()).run() }
      handled() { consume(alias) }
      safe() { forward(() => 1) }
      caught() { try { alias() } catch (e) { if (e instanceof Failure) return; else { throw e } } }
      rethrow() { try { alias() } catch (e) { throw e } }
      recurse() { recursive(2) }
      field() { new Init() }
      base() { new Derived() }
      getter() { return task.value }
      setter() { task.value = 3 }
      omitted() { defaults() }
      supplied() { defaults(42) }
      /** @throws {Failure} */ declared() { forward(alias) }
      /** @throws {Failure} */ redundant() { consume(alias) }
    }
    alias()
  `
  const caller = resolve(cwd, 'test/writer.ts')
  const sources = new Map([[fileName, provider], [caller, consumer]])
  const host = ts.createCompilerHost(program.getCompilerOptions())
  const load = host.getSourceFile
  host.getSourceFile = (path, ...args) => {
    const text = sources.get(resolve(path))
    return text === undefined ? load(path, ...args) : ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  }
  const typed = ts.createProgram([...sources.keys()], program.getCompilerOptions(), host)
  assert.deepEqual(ts.getPreEmitDiagnostics(typed).map(d => d.messageText), [])
  const config = staticOop({parserOptions: {programs: [typed]}})
  const result = linter.verify(consumer, config, caller)
  const lines = consumer.split('\n')
  assert.deepEqual(result.filter(d => d.fatal), [])
  assert.deepEqual(select('checked-exceptions', result).map(d => [lines[d.line-1].trim().split('(')[0], d.message]), [
    ...['arrow', 'iife', 'direct', 'forwarded', 'method', 'external', 'later', 'stored', 'immediate', 'rethrow', 'recurse', 'field', 'base', 'getter']
      .map(name => [name, '缺少覆盖 Failure 的 @throws 声明。']),
    ['setter', '缺少覆盖 WriteFailure 的 @throws 声明。'],
    ['omitted', '缺少覆盖 Failure 的 @throws 声明。'],
    ['alias', '顶层必须捕获受检异常 Failure。'],
  ])
  assert.deepEqual(select('no-redundant-throws', result).map(d => lines[d.line-1].trim()),
    ['/** @throws {Failure} */ redundant() { consume(alias) }'])
  const definitions = linter.verify(provider, config, fileName)
  assert.deepEqual(select('checked-exceptions', definitions), [])
  assert.deepEqual(select('no-redundant-throws', definitions), [])
})

test('invalid JSDoc throws types are diagnosed by the checked rule and jsdoc rules', () => {
  const source = [
    "import { CheckedException } from 'static-oop-for-aot'",
    'class Failure extends CheckedException {}',
    'class Other extends Error {}',
    'class Service {',
    '  /** @throws {Error} */ first() {}',
    '  /** @throws {Other} */ second() {}',
    '  /** @throws */ third() {}',
    '  /** @throws {Failure} */ fourth() { throw new Failure() }',
    '  fifth() { this.fourth() }',
    '}',
  ].join('\n')
  const host = ts.createCompilerHost(program.getCompilerOptions())
  const load = host.getSourceFile
  host.getSourceFile = (path, ...args) => resolve(path) === fileName
    ? ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true) : load(path, ...args)
  const typed = ts.createProgram([fileName], program.getCompilerOptions(), host)
  const result = linter.verify(source, staticOop({parserOptions: {programs: [typed]}}), fileName)
  assert.deepEqual(select('checked-exceptions', result).map(d => d.line), [5, 6, 7, 9])
  assert.equal(result.some(d => d.ruleId === 'jsdoc/require-throws-type' && d.line === 7), true)
  assert.deepEqual(select('no-redundant-throws', result), [])
  assert.deepEqual(select('no-reflection', result), [])
})

test('unchecked exceptions may escape, be documented, and widen overrides', () => {
  const source = [
    "import { CheckedException, UncheckedException } from 'static-oop-for-aot'",
    'class Failure extends CheckedException { private readonly id: number = 1 }',
    'class Bug extends UncheckedException { private readonly id: number = 1 }',
    'class Detail extends Bug { private readonly detail: number = 1 }',
    'class Base {',
    '  public run(): void {}',
    '}',
    'class Child extends Base {',
    '  public override run(): void { throw new Bug() }',
    '}',
    'class Service {',
    '  public fail(): void { throw new Bug() }',
    '  /** @throws {Bug} */ documented(): void { throw new Detail() }',
    '  /** @throws {Bug} */ unused(): void {}',
    '  /** @throws {Failure} */ mixed(): void {',
    '    this.fail()',
    '    throw new Failure()',
    '  }',
    '  public caught(): void {',
    '    try { this.fail() }',
    '    catch (e: unknown) {',
    '      if (e instanceof Bug) return',
    '      else { throw e }',
    '    }',
    '  }',
    '}',
    'throw new Bug()',
  ].join('\n')
  const host = ts.createCompilerHost(program.getCompilerOptions())
  const load = host.getSourceFile
  host.getSourceFile = (path, ...args) => resolve(path) === fileName
    ? ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true) : load(path, ...args)
  const typed = ts.createProgram([fileName], program.getCompilerOptions(), host)
  assert.deepEqual(ts.getPreEmitDiagnostics(typed).map(d => d.messageText), [])
  const result = linter.verify(source, staticOop({parserOptions: {programs: [typed]}, rules: 'all'}), fileName)
  assert.deepEqual(result.filter(d => d.fatal), [])
  assert.deepEqual(select('checked-exceptions', result), [])
  assert.deepEqual(select('closed-world', result), [])
  assert.deepEqual(select('named-errors', result), [])
  assert.deepEqual(select('no-redundant-throws', result).map(d => d.line), [14])
})

test('ESLint controls the namespace, severity and suppression', () => {
  const config = {files:['**/*.ts'], languageOptions:{parser:tseslint.parser}, plugins:{custom:plugin}, rules:{'custom/no-type-alias':'warn'}}
  const result = linter.verify('type Input = number',config,'sample.ts')
  assert.deepEqual(result.map(d=>[d.ruleId,d.severity,d.line,d.column]), [['custom/no-type-alias',1,1,1]])
  assert.deepEqual(linter.verify('// eslint-disable-next-line custom/no-type-alias -- demo\ntype Input = number',config,'sample.ts'),[])
})

test('union identity survives whitespace but cannot move between declarations', () => {
  const before = 'interface Job { input: string | null }'
  const baseline = new Map([['sample.ts',before]])
  assert.deepEqual(select('no-union',lint('\n'+before,{baseline})),[])
  assert.equal(select('no-union', lint(before, {baseline, strict: true})).length, 1)
  assert.equal(select('no-union',lint(before.replace('input','output'),{baseline})).length,1)
  assert.equal(select('no-union',lint('type X = T[keyof T]')).length,1)
})

test('reflection, external inputs and strict mode respect the selected baseline', () => {
  const input = 'Object.entries(value)\nif ("name" in value) value["name"]\n/** @input request */\nfunction read(x: unknown): void {}'
  const baseline = new Map([['sample.ts',input]])
  const result = lint(input,{baseline,strict:true,externalInputTag:'input'})
  assert.deepEqual(select('no-reflection',result).map(d=>d.line),[1,2,2])
  assert.deepEqual(select('no-internal-unknown',result),[])
  assert.deepEqual(select('no-reflection',lint(input,{baseline})),[])
})

test('static dispatch blocks runtime class changes without blocking normal protocols', () => {
  const blocked = [
    'Base.prototype.run = replacement',
    'const { prototype: methods } = Base',
    'Base["prototype"].run()',
    'const {setPrototypeOf: set} = Object',
    'globalThis.Object.create(base)',
    'const hook = Symbol.hasInstance',
    'class Hook { static [Symbol.hasInstance]() { return true } }',
    '@decorate class Decorated {}',
    'class Derived extends mixin(Base) {}',
    'const Late = class extends Base {}',
    'const reflection = Reflect',
    'new Proxy(value, {})',
    'const proto = obj.__proto__',
    'const {hasInstance: key} = Symbol',
  ]
  const source = [
    ...blocked,
    'class Base { read() { return 1 } }',
    'class Valid extends Base { override read() { return super.read() } }',
    'const test = value instanceof Valid',
    'const iter = values[Symbol.iterator]()',
    'const data = { prototype: 1 }; data.prototype',
    'class Access { get value() { return 1 } }',
  ].join('\n')
  const result = lint(source)
  assert.deepEqual(result.filter(item => item.fatal), [])
  assert.deepEqual(select('no-reflection', result).map(item => item.line), blocked.map((_, i) => i + 1))
})

test('the emitter and preset use the same typed dispatch checks across aliases', () => {
  const source = [
    'class Base {}',
    'const O = Object, S = Symbol',
    'O.getPrototypeOf(Base)',
    'const { defineProperty: define } = O',
    'const hook = S.hasInstance',
    'const Alias = Base; Alias.prototype',
    'function derive(parent: typeof Base) { class Derived extends parent {} }',
    'class Child extends Base {}',
    'const model = { prototype: 1, create() {} }; model.create(); model.prototype',
  ].join('\n')
  const host = ts.createCompilerHost(program.getCompilerOptions())
  const load = host.getSourceFile
  host.getSourceFile = (path, ...args) => resolve(path) === fileName
    ? ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true) : load(path, ...args)
  const typed = ts.createProgram([fileName], program.getCompilerOptions(), host)
  const input = typed.getSourceFile(fileName)
  const checker = typed.getTypeChecker()
  const lines = []
  function visit(node) {
    if (StaticDispatch.violates(node, () => checker))
      lines.push(input.getLineAndCharacterOfPosition(node.getStart()).line + 1)
    ts.forEachChild(node, visit)
  }
  visit(input)
  assert.deepEqual(lines, [3, 4, 5, 6, 7])
  const result = linter.verify(source, staticOop({parserOptions: {programs: [typed]}}), fileName)
  assert.deepEqual(select('no-reflection', result).map(item => item.line), lines)
})

test('catch requires an unknown binding and the original value in the final else', () => {
  const run = text => select('catch-dispatch',lint('function f(){try { load() } catch '+text+'}'))
  assert.deepEqual(run('(e: unknown) { if (e instanceof Error) return; else { throw e } }'), [])
  assert.equal(run('(e) { throw e }').length, 1)
  assert.equal(run('(e: unknown) { if (e instanceof Error) return; else { throw other } }').length,1)
})

test('class identity, dynamic types and dictionary contracts are independent rules', () => {
  const result = lint('class X {} class Y { private id: number } type Unsafe = Map<string, any>')
  for(const name of ['nominal-class','no-type-alias','typed-dictionary','no-any']) assert.equal(select(name,result).length,1,name)
  assert.equal(select('no-computed-type',lint('type X<T> = T extends string ? T : never')).length,1)
})

test('constructor parameter properties are rejected as unsupported sugar', () => {
  const sugar = '构造器参数属性不受支持；实例状态必须写成成员。'
  const barrier = '类必须以私有构造器或私有实例成员维持名义屏障；同构类禁止结构兼容。'
  const stored = lint('class Stored { constructor(private readonly value: number) {} }')
  assert.deepEqual(select('nominal-class', stored).map(item => item.message), [sugar, barrier])
  const kept = lint('class Kept { private readonly id: number = 0; constructor(private readonly value: number) {} }')
  assert.deepEqual(select('nominal-class', kept).map(item => item.message), [sugar])
  const written = lint('class Written { private readonly value: number; constructor(value: number) { this.value = value } }')
  assert.deepEqual(select('nominal-class', written), [])
})

test('implicit constructors and super calls to implicit bases keep checking', () => {
  const source = [
    'class Base { public read(): number { return 1 } }',
    'class Child extends Base { public constructor() { super() } }',
    'class Held { private readonly id: number = 0 }',
    'new Child()',
    'new Held()',
  ].join('\n')
  const project = compileChecked(source)
  assert.deepEqual(ts.getPreEmitDiagnostics(project).map(d => d.messageText), [])
  const result = linter.verify(source, staticOop({ parserOptions: { programs: [project] }, rules: 'all' }), fileName)
  assert.deepEqual(result.filter(item => item.fatal), [])
  assert.equal(select('nominal-class', result).length, 2)
})

test('named contracts pass and nested anonymous contracts fail', () => {
  const source = [
    'interface Person { readonly name: string }',
    'interface Allowed { readonly person: Person }',
    'interface Nested { readonly value: { readonly id: string } }',
    'interface Schema { readonly value: z.ZodType<{ readonly id: string }> }',
    'const record: { readonly name: string } = input',
    'function convert(input: { readonly id: string }): { readonly value: string } { return input }',
  ].join('\n')
  assert.deepEqual(select('no-inline-object',lint(source)).map(d=>d.line),[3,4,5,6,6])
})

test('one documented fallback covers one operator in its own scope', () => {
  const result = lint('/** @fallback The input may be missing. */\nfunction run(a,b){ return a ?? b ?? 0 }')
  assert.deepEqual(select('require-fallback-reason',result).map(d=>d.line),[2])
})

test('every getOr call consumes one fallback reason for the whole call', () => {
  const source = [
    '/** @fallback Missing measurements have no numeric value. */',
    'function read(x) {',
    '  x.getOr(0)',
    '  x.getOr(NaN)',
    '  x ??= 0',
    '}',
    '/** @fallback Missing input defaults to zero. */',
    'function other(x) {',
    '  const run = /** @fallback A missing payload needs the requested sentinel. */ () => x.getOr((NaN))',
    '  x ?? 0',
    '  x.getOr(NaN)',
    '}',
    'function ordinary(x, NaN, Number) { x.getOr(NaN); x.getOr(Number.NaN) }',
    'function ignored(x) { x.getOr(0); x.getOr("NaN"); x.other(NaN); x.getOr(x.NaN) }',
    'function nested(x, y) { x.getOr(y.getOr(0)) }',
  ].join('\n')
  const rule = 'require-fallback-reason'
  assert.deepEqual(select(rule, lint(source)).map(m => [m.line, m.column]),
    [[4, 3], [5, 5], [11, 3], [13, 37], [13, 51],
      [14, 23], [14, 35], [14, 65], [15, 25], [15, 33]])
  assert.deepEqual(select(rule, lint(source, {rules: {'static-oop/require-fallback-reason': false}})), [])
})

test('arrows capture stable bindings, including one initialization per path', () => {
  const source = [
    'function run(flag, values, item) {',
    '  let fixed = 1; const read = () => fixed + item.id',
    '  let n; if (flag) n = 1; else n = 2; const branch = () => n',
    '  let only; if (flag) return; only = 1; const later = () => only',
    '  let first; [first = 0] = values; const head = () => first',
    '  for (const value of values) { let copy; copy = value; const pick = () => copy }',
    '  for (let i = 0; i < 3; i += 1) { const j = i; values.push(() => j) }',
    '  for (let value of values) { const run = () => value }',
    '  let state = { n: 0 }; const update = () => { state.n += 1; values[0] = state }',
    '  let changed = 0; changed += 1; const shadow = (changed) => changed',
    '  const local = () => { let x = 0; x += 1; return x }',
    '  const typeOnly = (): typeof changed => 0',
    '  const field = () => item.changed',
    '}',
  ].join('\n')
  assert.deepEqual(select('no-mutable-arrow-capture', lint(source)), [])
})

test('arrows reject writes anywhere in the binding scope and missing initialization', () => {
  const cases = [
    'let x = 0; x = 1; return () => §x + x',
    'let x = 0; const f = () => §x; x += 1; return f',
    'let x = 0; return () => { §x++ }',
    'let x = 0; return () => { §x = 2 }',
    'let x = 0; function edit(){ x = 3 } return () => §x',
    'let x = 0; [x] = xs; return () => ({ x: §x })',
    'let x = 0; ({x} = obj); return () => () => §x',
    'let x; if (flag) x = 1; return () => §x',
    'let x; const f = () => §x; x = 1; return [f, () => x]',
    'const f = () => §x; let x = 1; return f',
    'let x; x = xs.map(() => §x); return () => x',
    'let x; [x, x] = xs; return () => §x',
    'let x; for (const item of xs) { x = item; xs.push(() => §x) }',
    'let x; x = 1; if (flag) x = 2; return () => §x',
    'let x; while (flag) { x = 1 } return () => §x',
    'let x; return () => { §x = 1 }',
    'for (let i = 0; i < 3; i += 1) xs.push(() => §i)',
    'for (let x of xs) { x = 0; xs.push(() => §x) }',
    'flag = false; return () => §flag',
    'let x = 0; const f = () => §x; const g = () => §x; x = 1; return [f, g]',
    'try {} catch (e) { e = 0; return () => §e }',
  ].map((body, i) => 'function f' + i + '(flag, xs, obj) { ' + body + ' }')
  const source = cases.join('\n').replaceAll('§', '')
  const rule = 'no-mutable-arrow-capture'
  for (const settings of [{}, {rules: 'all'}]) {
    assert.deepEqual(select(rule, lint(source, settings)).map(m => [m.line, m.column, m.severity]),
      cases.flatMap((line, i) => [...line.matchAll(/§/g)].map((mark, j) => [i + 1, mark.index + 1 - j, 2])))
  }
  assert.deepEqual(select(rule, lint(source, {rules: {'static-oop/no-mutable-arrow-capture': false}})), [])
  assert.deepEqual(select(rule, lint(source, {tests: ['sample.ts']})), [])
})

test('optional properties, causes and shared plugin rules apply in the same config', () => {
  const result = lint('interface Bad { value?: string }\nclass Reader { read() { try { load() } catch (e) { throw new Error("failure") } } }')
  assert.ok(select('declarations',result).some(d=>d.line===1))
  assert.ok(result.some(d=>d.ruleId==='preserve-caught-error'))
  assert.ok(lint('throw Error()').some(d=>d.ruleId==='unicorn/throw-new-error'))
  assert.ok(lint('/* eslint-disable */').some(d=>d.ruleId==='eslint-comments/no-use'))
})

test('cross-file analysis resolves clearing writes and overloaded method decorators', () => {
  const writer = fileURLToPath(new URL('./writer.ts', import.meta.url))
  const shared = ts.createProgram([writer, fileName],program.getCompilerOptions())
  assert.deepEqual(ts.getPreEmitDiagnostics(shared).map(d=>d.messageText),[])
  const config = staticOop({parserOptions: {programs: [shared]}})
  const caller = linter.verify(shared.getSourceFile(writer).text, config, writer)
  assert.deepEqual(select('checked-exceptions', caller).map(d => d.message), [
    '缺少覆盖 DetailError 的 @throws 声明。',
  ])
  const result = linter.verify(file.text, config, fileName)
  assert.deepEqual(select('no-redundant-nullable',result), [])
  const onlySample = staticOop({files:['test/sample.ts'], parserOptions:{programs:[shared]}})
  assert.deepEqual(select('no-redundant-nullable', linter.verify(file.text, onlySample, fileName)), [])
  assert.deepEqual(select('no-redundant-option',result).map(d=>d.message),
    ['constant','name'].map(name=>'字段 '+name+' 的所有写入均有值，移除 Option 包装。'))
})

test('the recommended preset works without a consumer rule registration', () => {
  const result = linter.verify(file.text, [...plugin.configs.recommended, {
    files:['**/*.ts'], languageOptions:{parserOptions:{projectService:false,programs:[program]}},
  }],fileName)
  assert.deepEqual(result.filter(d=>d.fatal),[])
  assert.ok(select('checked-exceptions',result).length > 0)
  assert.equal(select('no-redundant-option',result).length,3)
})

test('a relative filename uses the configured ESLint cwd when matching a baseline', () => {
  const source = 'interface Input { key: string | number }'
  const child = new Linter({cwd: fileURLToPath(new URL('./', import.meta.url))})
  const config = staticOop({typed: false, baseline: new Map([['moved.ts', source]])})
  assert.deepEqual(select('no-union', child.verify(source, config, 'moved.ts')), [])
  assert.equal(select('no-union', child.verify(source.replace('key', 'id'), config, 'moved.ts')).length, 1)
})

test('switches apply across scopes, retain other diagnostics and never mutate the preset', () => {
  const code = 'const value: any = x as any'
  const rules = { 'static-oop/no-type-assertion': false, 'static-oop/declarations': false }
  const result = lint(code, {rules})
  assert.deepEqual(select('no-type-assertion', result), [])
  assert.deepEqual(select('declarations', result), [])
  assert.ok(select('no-any', result).length)
  assert.equal(select('no-type-assertion', lint(code)).length, 1)
  assert.throws(() => staticOop({rules: {'static-oop/typo': true}}), /typo/)
  assert.throws(() => staticOop({rules: {'no-eval': 'off'}}), /no-eval/)
  assert.ok(lint('eval("a")').some(m => m.ruleId === 'no-eval'))
  assert.ok(!lint('eval("a")', {rules: {'no-eval': false}}).some(m => m.ruleId === 'no-eval'))
  assert.ok(lint(code, {rules: 'all'}).some(m => m.ruleId === '@typescript-eslint/no-unused-vars'))
  assert.ok(lint(code, {rules: 'all'}).every(m => !m.fatal))
})

test('allowing a default page function keeps other declarations checked', () => {
  const result = lint('export default function Page() {}\nfunction extra() {}', {
    allowDefaultFunction: true,
  })
  assert.deepEqual([...new Set(select('declarations', result).map(m => m.line))], [2])
  assert.equal(select('declarations', lint('export default function Page() {}')).length > 0, true)
})

test('default exports are accepted without lifting other top-level restrictions', () => {
  for (const source of ['export default 1', 'export default class Sample { private constructor() {} }']) {
    const diagnostics = lint(source, {rules: 'all'})
    assert.deepEqual(select('declarations', diagnostics), [])
    assert.deepEqual(select('closed-world', diagnostics), [])
  }
  assert.equal(select('closed-world', lint('export = 1', {rules: 'all'})).length > 0, true)
})

test('the copy detector is a development check only', () => {
  assert.ok(manifest.devDependencies.jscpd)
  assert.ok(!manifest.dependencies.jscpd && !manifest.peerDependencies.jscpd)
  for (const preset of [plugin.configs.recommended, staticOop({rules: 'all'})]) {
    for (const entry of preset) {
      assert.ok(!Object.keys(entry.plugins ?? {}).some(id => id.includes('jscpd')))
      assert.ok(!Object.keys(entry.rules ?? {}).some(id => id.includes('jscpd')))
    }
  }
  assert.throws(() => staticOop({rules: {jscpd: true}}), /Unknown static-oop rules/)
})

test('ESLint tuples replace preset parameters and severity without changing defaults', () => {
  const code = 'class X { f(x) { x.prop = 1; x = 2; return x == null } }'
  const check = rules => lint(code, {rules})
    .filter(d => d.fatal || ['no-param-reassign', 'eqeqeq'].includes(d.ruleId))
    .map(d => [d.ruleId, d.severity])
  assert.deepEqual(check({
    'no-param-reassign': ['warn', {props: false}],
    eqeqeq: ['error', 'always', {null: 'ignore'}],
  }), [['no-param-reassign', 1]])
  assert.deepEqual(check({'no-param-reassign': true}), [
    ['no-param-reassign', 2], ['no-param-reassign', 2], ['eqeqeq', 2],
  ])
})

test('syntax switches control each restriction independently', () => {
  const cases = {
    typePredicates: 'interface X { f(x: number): x is 1 }',
    optionalParameters: 'interface X { f(x?: number): void }',
    optionalMembers: 'interface X { x?: number }',
    undefinedTypes: 'interface X { x: undefined }',
    readonlyFields: 'class X { public x = 1 }',
    readonlyInputs: 'interface X { f(a: string[], b: Map<string, number>): void }',
    topLevel: 'const x = 1',
    standaloneFunctions: 'class X { f() { function nested() {} } }',
    typeAssertions: 'class X { private x = 1 as number }',
    definiteAssignmentAssertions: 'class X { private x!: number }',
  }
  const code = Object.values(cases).join('\n')
  const diagnostics = syntax => lint(code, {syntax})
    .filter(d => d.fatal || ['static-oop/declarations', 'static-oop/no-type-assertion'].includes(d.ruleId))
    .map(d => d.line)
  const expected = [1, 2, 3, 4, 5, 6, 6, 7, 8, 9, 10]
  assert.deepEqual(diagnostics({}), expected)
  for (const [i, name] of Object.keys(cases).entries()) {
    assert.deepEqual(diagnostics({[name]: false}), expected.filter(line => line !== i + 1), name)
  }
})

test('file scopes isolate plugins, test checks and exclusions', () => {
  const configs = [
    ...staticOop({
      typed: false,
      files: ['src/**/*.ts'],
      tests: ['src/**/*.test.ts'],
      ignores: ['src/generated/**'],
    }),
    ...staticOop({typed: false, files: ['pages/**/*.ts'], allowDefaultFunction: true}),
  ]
  const verify = file => linter.verify('export default function Page(x: any) { return x ?? 1 }', configs, file)
    .filter(d => d.fatal || d.ruleId?.startsWith('static-oop/')).map(d => d.ruleId)
  assert.deepEqual(verify('src/generated/a.ts'), [])
  assert.deepEqual(verify('unrelated.ts'), [])
  assert.deepEqual(verify('src/a.test.ts'), [
    'static-oop/declarations', 'static-oop/declarations', 'static-oop/require-fallback-reason',
  ])
  assert.deepEqual(verify('pages/a.ts'), [
    'static-oop/closed-world',
    'static-oop/no-any',
    'static-oop/closed-world',
    'static-oop/require-fallback-reason',
  ])
  assert.ok(verify('src/a.ts').includes('static-oop/no-any'))
})

test('syntax-only mode leaves unrelated rules and parser settings alone', () => {
  const configs = staticOop({typed: false, rules: 'all', parserOptions: {jsDocParsingMode: 'none'}})
  const rules = Object.assign({}, ...configs.map(entry => entry.rules))
  assert.equal(configs.find(entry => entry.languageOptions).languageOptions.parserOptions.jsDocParsingMode, 'none')
  assert.ok(!Object.hasOwn(rules, '@typescript-eslint/no-floating-promises'))
  assert.ok(!Object.hasOwn(rules, 'static-oop/checked-exceptions'))
  assert.ok(!Object.hasOwn(rules, '@typescript-eslint/no-unsafe-assignment'))
  assert.equal(rules['@typescript-eslint/no-unused-vars'], 'error')
})

test('all covers every registered rule and a single switch disables every occurrence', () => {
  const preset = staticOop({ rules: 'all' })
  const rules = preset.flatMap(entry => Object.entries(entry.rules ?? {}))
  const ids = new Set(rules.map(([id]) => id))
  for (const name of Object.keys(plugin.rules)) assert.ok(ids.has('static-oop/' + name))
  for (const [id, setting] of rules)
    assert.equal(Array.isArray(setting) ? setting[0] : setting, 'error', id)
  for (const id of ids) {
    const scoped = staticOop({ rules: { [id]: false } })
    for (const entry of scoped) {
      if (entry.rules && Object.hasOwn(entry.rules, id)) assert.equal(entry.rules[id], 'off', id)
    }
  }
})
