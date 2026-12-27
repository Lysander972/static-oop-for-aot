import plugin, { staticOop, StaticDispatch } from 'static-oop-for-aot'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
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

test('one flat config reports type, catch, throws, index and Option violations', () => {
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d => d.messageText), [])
  assert.deepEqual(messages.filter(d => d.fatal), [])
  assert.deepEqual(select('checked-exceptions').map(d => d.message), [
    '缺少覆盖 DetailError 的 @throws 装饰器声明。',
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
  assert.deepEqual(select('list-subscript').map(d => file.text.split('\n')[d.line-1].trim()), ['export const byId = lookup[0]'])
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

test('only the package method decorator is exempt, including renamed imports', () => {
  const source = [
    "import { throws as raises } from '@lilysandros/checked-exceptions'",
    "import * as checked from '@lilysandros/checked-exceptions'",
    "import { throws } from 'unrelated'",
    'class Service {',
    '  @raises(Failure) first() {}',
    '  @checked.throws(Failure) second() {}',
    '  @throws(Failure) third() {}',
    '  @other() fourth() {}',
    '}',
    '@raises(Failure) class Invalid {}',
    'class Multi { @checked.throws(First, Second) both() {} }',
    'class Local { @throws(First, Second) both() {} }',
    'function nested(raises) { class Hidden { @raises(Failure) run() {} } }',
  ].join('\n')
  const diagnostics = lint(source)
  assert.deepEqual(diagnostics.filter(item => item.fatal), [])
  assert.deepEqual(select('no-reflection', diagnostics).map(d => d.line), [7, 8, 10, 12, 13])
  const host = ts.createCompilerHost(program.getCompilerOptions())
  const load = host.getSourceFile
  host.getSourceFile = (path, ...args) => resolve(path) === fileName
    ? ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true) : load(path, ...args)
  const project = ts.createProgram([fileName], program.getCompilerOptions(), host)
  const config = staticOop({typed: false, parserOptions: {programs: [project]}})
  const withProgram = linter.verify(source, config, fileName)
  assert.deepEqual(select('no-reflection', withProgram).map(d => d.line), [7, 8, 10, 12, 13])
})

test('invalid decorator arguments are diagnosed by TypeScript and the checked rule', () => {
  const source = [
    "import { CheckedException, throws as raises } from '@lilysandros/checked-exceptions'",
    'class Failure extends CheckedException {}',
    'class Other extends Error {}',
    'class Service {',
    '  @raises(Error) first() {}',
    '  @raises(Other) second() {}',
    '  @raises() third() {}',
    '  @raises(Failure) fourth() { throw new Failure() }',
    '  fifth() { this.fourth() }',
    '}',
  ].join('\n')
  const host = ts.createCompilerHost(program.getCompilerOptions())
  const load = host.getSourceFile
  host.getSourceFile = (path, ...args) => resolve(path) === fileName
    ? ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true) : load(path, ...args)
  const typed = ts.createProgram([fileName], program.getCompilerOptions(), host)
  assert.deepEqual(typed.getSemanticDiagnostics(typed.getSourceFile(fileName)).map(d => d.code), [2345, 2345, 2555])
  const result = linter.verify(source, staticOop({parserOptions: {programs: [typed]}}), fileName)
  assert.deepEqual(select('checked-exceptions', result).map(d => d.line), [5, 6, 7, 9])
  assert.deepEqual(select('no-redundant-throws', result), [])
  assert.deepEqual(select('no-reflection', result), [])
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
    '缺少覆盖 DetailError 的 @throws 装饰器声明。',
  ])
  const result = linter.verify(file.text, config, fileName)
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
    topLevelExceptions: ':not(ExportDefaultDeclaration)',
    allowDefaultFunction: true,
  })
  assert.deepEqual([...new Set(select('declarations', result).map(m => m.line))], [2])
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
