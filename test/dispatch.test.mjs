import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { Linter } from 'eslint'
import ts from 'typescript'
import { DispatchPlan, StaticDispatch, staticOop } from 'static-oop-for-aot'

function compile(lines) {
  const file = resolve('test/dispatch-generated.ts')
  const options = {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.NodeNext,
    strict: true,
    types: [],
    noEmit: true,
  }
  const source = ts.createSourceFile(file, lines.join('\n'), options.target, true)
  const host = ts.createCompilerHost(options)
  const read = host.getSourceFile
  host.getSourceFile = (name, ...args) => (resolve(name) === file ? source : read(name, ...args))
  const program = ts.createProgram([file], options, host)
  return { source, program, checker: program.getTypeChecker() }
}

test('typed method writes through aliases, assignments and destructuring match the emitter', () => {
  const lines = [
    'export class Base { run() { return 1 } static run() { return 2 } callback = () => 1; set value(n: number) {} }',
    'class Child extends Base { override run() { return super.run() } }',
    'const item = new Child(), alias: Base = item, parent = Child, patch = Object.assign',
    'const fn = () => 7',
    'interface Shape { run(): number }',
    'const shape: Shape = alias',
  ]
  const rejected = []
  for (const receiver of ['item', 'alias', 'shape', 'Base', 'Child', 'parent']) {
    const member = receiver + '.run'
    for (const assignment of [
      `${member} = fn`,
      `(${member}) ||= fn`,
      `${member} ??= fn`,
      `${member} &&= fn`,
      `[${member}] = [fn]`,
      `({run: ${member}} = {run: fn})`,
      `for (${member} of [fn]) {}`,
      `Object.assign(${receiver}, {run: fn})`,
      `patch(${receiver}, {}, {run: fn})`,
      `delete ${member}`,
    ])
      rejected.push(lines.push(assignment + ';'))
  }
  lines.push(
    'item.callback = fn;',
    'item.value = 6;',
    'alias.run();',
    'const read = alias.run;',
    'Object.assign(item, {value: 8, callback: fn});',
    'Object.assign(item, new Child());',
    'const record = { run: fn }; record.run = fn;',
    'const local = {assign(a: Base, b: Shape) {}}; local.assign(item, {run: fn});',
  )
  checkDispatch(lines, rejected)
})

test('method identity survives typed boundaries without forbidding callback fields', () => {
  const lines = [
    'class Base { run() { return 1 } static run() { return 2 } }',
    'class Child extends Base {}',
    'interface Method { run(): number }',
    'interface View { readonly run: () => number }',
    'interface Slot { run: () => number }',
    'class Callback { run = () => 4 }',
    'const item = new Child(), incoming: Method = item, alias = item',
    'function create() { return item }',
    'function take(value: Slot) { value.run = () => 5 }',
    'let slot: Slot = {run: () => 0}',
    'const values: Slot[] = []',
    'const field = new Callback()',
    'take(field); field.run = () => 6; take(slot);',
    'interface PathObject { search: string }',
    'function path(input: string | PathObject) {}',
    "path('file.ts');",
    "function names(input: string) { path(input) }",
    "function unrelated(input: Method | string) { const keep: Method | PathObject | string = input }",
    'function needsSlot(value: Slot | string) {}',
    'declare const maybe: Method | string',
    'function keepView(value: View | string) {}',
    'keepView(maybe);',
  ]
  const rejected = [lines.push('needsSlot(maybe);')]
  for (const [i, source] of ['Base','Child','item','alias','incoming','new Child()','create()'].entries()) {
    lines.push(`const view${i}: View = ${source}, method${i}: Method = ${source}, frozen${i}: Readonly<Slot> = ${source};`)
    for (const assignment of [
      `const init${i}: Slot = ${source}`,
      `const data${i}: Callback = ${source}`,
      `slot = ${source}`,
      `take(${source})`,
      `values.push(${source})`,
      `function result${i}(): Slot { return ${source} }`,
      `const outer${i}: { child: Slot } = { child: ${source} }`,
      `const nested${i}: Slot = (${source})`,
      `const branch${i}: Slot = true ? ${source} : item`,
      `needsSlot(${source})`,
    ]) rejected.push(lines.push(assignment + ';'))
  }
  checkDispatch(lines, rejected, true)
})

function checkDispatch(lines, rejected, valid = false) {
  const { source, program, checker } = compile(lines)
  if (valid) assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d => d.messageText), [])
  const found = []
  function visit(node) {
    if (StaticDispatch.violates(node, () => checker))
      found.push(source.getLineAndCharacterOfPosition(node.getStart()).line + 1)
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.deepEqual(found, rejected)
  const messages = new Linter().verify(
    source.text,
    staticOop({ parserOptions: { programs: [program] } }),
    source.fileName,
  )
  assert.deepEqual(
    messages.filter((m) => m.fatal),
    [],
  )
  assert.deepEqual(
    messages.filter((m) => m.ruleId === StaticDispatch.rule).map((m) => m.line),
    rejected,
  )
}

test('a base is intermediate only while its class value stays internal', () => {
  const lines = ['export class Root { run() { return 1 } }']
  const expected = []
  const uses = [
    '',
    'let v$: C$',
    'const is$ = new Leaf$() instanceof C$',
    'function f$(C$: number) { return C$ }',
    'new C$()',
    'export { C$ as Named$ }',
    'const alias$ = C$',
    'const box$ = { C$ }',
    'const factory$ = () => C$',
    'const registry$ = [C$]',
    'const ref$ = C$.name',
    'const pick$ = true ? C$ : Root',
  ]
  for (const [i, use] of uses.entries()) {
    lines.push(
      `class C${i} extends Root {}`,
      `class Leaf${i} extends C${i} {}`,
      use.replaceAll('$', String(i)),
    )
    if (i < 4) expected.push('C' + i)
  }
  const { source, program, checker } = compile(lines)
  assert.deepEqual(
    ts.getPreEmitDiagnostics(program).map((d) => d.messageText),
    [],
  )
  const plan = new DispatchPlan(checker, [source])
  assert.deepEqual(
    source.statements
      .filter(ts.isClassDeclaration)
      .filter((c) => plan.isIntermediate(c))
      .map((c) => c.name.text),
    expected,
  )
})
