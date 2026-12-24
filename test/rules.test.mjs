import { AccessRules, Diagnostic, FallbackRule } from '../dist/index.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import {
  CheckedExceptionRules,
  FieldPresence,
  JavaStyle,
  StaticRules,
  StyleRule,
  TypeRules,
} from '../dist/index.js'

const fileName = fileURLToPath(new URL('./sample.ts', import.meta.url))
const program = ts.createProgram([fileName], {
  strict: true,
  module: ts.ModuleKind.NodeNext,
  target: ts.ScriptTarget.ES2023,
  types: [],
  noEmit: true,
})
const file = program.getSourceFile(fileName)
const domainError = file.statements.find(
  (node) => ts.isClassDeclaration(node) && node.name.text === 'DomainError',
)
const rootSymbol = program.getTypeChecker().getSymbolAtLocation(domainError.name)
const parse = (text) => ts.createSourceFile('example.ts', text, ts.ScriptTarget.Latest, true)

test('the sample resolves the real Option declarations', () => {
  assert.deepEqual(
    ts.getPreEmitDiagnostics(program).map((d) => d.messageText),
    [],
  )
})

test('shared ESLint plugins expose registered rules', async () => {
  const { unicorn, eslintComments } = await import('ts-java-rules/eslint')
  for (const plugin of [unicorn, eslintComments]) {
    assert.ok(Object.keys(plugin.rules).length > 0)
  }
})

test('checked calls propagate, wider contracts cover them and specific branches come first', () => {
  const checker = new CheckedExceptionRules(program, { symbol: rootSymbol })
  const diagnostics = checker.check(file)
  assert.deepEqual(
    diagnostics.map((item) => item.message),
    [
      '缺少覆盖 DetailError 的 JSDoc @throws 契约。',
      '异常分支必须按具体派生类型到父类型排列。',
      '@throws 类型必须继承 DomainError。',
    ],
  )
  const first = diagnostics[0]
  assert.equal(first.ruleId, 'java-style/checked-exceptions')
  assert.equal(first.severity, 2)
  assert.equal(first.filePath, file.fileName)
  assert.ok(
    file.text.startsWith(
      'function missing',
      file.getPositionOfLineAndCharacter(first.line - 1, first.column - 1),
    ),
  )
  assert.throws(() => {
    const imported = file.statements.find(ts.isImportDeclaration)
    assert.ok(imported.importClause?.namedBindings)
    assert.ok(ts.isNamedImports(imported.importClause.namedBindings))
    const invalidRoot = program
      .getTypeChecker()
      .getSymbolAtLocation(imported.importClause.namedBindings.elements[0].name)
    assert.ok(invalidRoot)
    return new CheckedExceptionRules(program, { symbol: invalidRoot })
  }, /exception root must be a class/)
})

test('field analysis distinguishes constant writes from lookup and clearing', () => {
  assert.deepEqual(
    FieldPresence.check(program, [file]).map((field) => [field.ruleId, field.message]),
    ['fixed', 'constant', 'name'].map((name) => [
      'java-style/no-redundant-option',
      `字段 ${name} 的所有写入均有值，移除 Option 包装。`,
    ]),
  )
})

test('union identity survives whitespace but cannot move between declarations', () => {
  const before = 'interface Job { input: string | null }'
  assert.deepEqual(StaticRules.check(parse('\n' + before), before, StyleRule.Union), [])
  assert.equal(
    StaticRules.check(parse('interface Job { output: string | null }'), before, StyleRule.Union)
      .length,
    1,
  )
  assert.equal(StaticRules.check(parse('type X = T[keyof T]'), '', StyleRule.Union).length, 1)
})

test('runtime reflection checks use supplied project boundaries and preserve the baseline', () => {
  const source = parse(
    [
      'Object.entries(value)',
      "'name' in value",
      'value["name"]',
      'function parse(input: unknown): void {}',
    ].join('\n'),
  )
  const boundaries = (file) => ({
    externalInputs: [
      {
        start: file.getLineStarts()[3],
        end: file.end,
      },
    ],
    isRuntimeReflection: (node) =>
      AccessRules.isRuntimeReflection(node, file, () => program.getTypeChecker()),
  })
  const check = (input, baseline) =>
    StaticRules.check(input, baseline, StyleRule.Runtime, boundaries)
  assert.deepEqual(
    check(source, '').map((issue) => issue.ruleId),
    ['java-style/no-reflection', 'java-style/no-reflection', 'java-style/no-reflection'],
  )
  assert.deepEqual(check(source, source.text), [])
})

test('catch requires unknown and the original value in the final else', () => {
  const run = (text) =>
    StaticRules.check(parse('try { load() } catch ' + text), '', StyleRule.Catch)
  assert.deepEqual(run('(e: unknown) { if (e instanceof Error) return; else { throw e } }'), [])
  assert.equal(run('(e) { throw e }').length, 1)
  assert.equal(
    run('(e: unknown) { if (e instanceof Error) return; else { throw other } }').length,
    1,
  )
})

test('class identity, dynamic types and mutable dictionary contracts', () => {
  const codes = []
  const visit = (node) => {
    TypeRules.checkNode(
      node,
      (diagnostic) => codes.push(diagnostic.ruleId),
      () => false,
    )
    ts.forEachChild(node, visit)
  }
  visit(parse('class X {} class Y { private id: number } type Unsafe = Map<string, any>'))
  assert.deepEqual(codes, [
    'java-style/nominal-class',
    'java-style/no-type-alias',
    'java-style/typed-dictionary',
    'java-style/no-any',
  ])
})

test('named object contracts pass while nested anonymous contracts fail', () => {
  const file = parse(
    [
      'interface Person { readonly name: string }',
      'interface Allowed { readonly person: Person }',
      'interface Nested { readonly value: { readonly id: string } }',
      'interface Schema { readonly value: z.ZodType<{ readonly id: string }> }',
      'const record: { readonly name: string } = input',
      'function convert(input: { readonly id: string }): { readonly value: string } { return input }',
    ].join('\n'),
  )
  const findings = []
  const visit = (node) => {
    TypeRules.checkNode(
      node,
      (diagnostic) => findings.push(diagnostic),
      () => false,
    )
    ts.forEachChild(node, visit)
  }
  visit(file)
  assert.deepEqual(
    findings.map((finding) => [finding.ruleId, finding.line]),
    [
      ['java-style/no-inline-object', 3],
      ['java-style/no-inline-object', 4],
      ['java-style/no-inline-object', 5],
      ['java-style/no-inline-object', 6],
      ['java-style/no-inline-object', 6],
    ],
  )
})

test('one documented fallback covers one operator in its own scope', () => {
  const file = parse(
    '/** @fallback The input may be missing. */\nfunction run(a,b){ return a ?? b ?? 0 }',
  )
  const issues = FallbackRule.check(file)
  assert.equal(issues.length, 1)
  assert.equal(issues[0].ruleId, 'java-style/require-fallback-reason')
  assert.equal(issues[0].line, 2)
})

test('typed subscripts distinguish lists from numeric records', () => {
  const issues = AccessRules.listSubscripts(program, file)
  assert.deepEqual(
    issues.map((issue) => issue.ruleId),
    ['java-style/list-subscript'],
  )
  assert.ok(Diagnostic.format(issues[0]).endsWith('java-style/list-subscript'))
})

test('numeric subscript rule reports through the ESLint API', () => {
  const diagnostics = new Linter().verify(
    file.text,
    {
      files: ['**/*.ts'],
      languageOptions: {
        parser: tseslint.parser,
        parserOptions: { programs: [program] },
      },
      plugins: { 'java-style': { rules: { 'list-subscript': AccessRules.listSubscript } } },
      rules: { 'java-style/list-subscript': 'error' },
    },
    fileName,
  )
  assert.deepEqual(
    diagnostics.map((diagnostic) => diagnostic.ruleId),
    ['java-style/list-subscript'],
  )
  assert.equal(diagnostics[0].severity, 2)
  assert.equal(diagnostics[0].line, 72)
})
test('ESLint checks optional fields, inputs and missing catch cause', () => {
  const { restrictedSyntax } = JavaStyle.syntax()
  const lint = (code) =>
    new Linter()
      .verify(
        code,
        {
          files: ['**/*.ts'],
          languageOptions: { parser: tseslint.parser },
          rules: { 'no-restricted-syntax': restrictedSyntax, ...JavaStyle.catchRules() },
        },
        'sample.ts',
      )
      .map((d) => d.ruleId)
  assert.deepEqual(lint('interface Good { readonly value: string }'), [])
  assert.deepEqual(lint('interface Bad { value?: string }'), ['no-restricted-syntax'])
  assert.deepEqual(
    lint('class Reader { read() { try { load() } catch (e) { throw new Error("failure") } } }'),
    ['preserve-caught-error'],
  )
})
