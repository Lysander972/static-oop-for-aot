import assert from 'node:assert/strict'
import { test } from 'node:test'
import ts from 'typescript'
import { Option } from 'static-oop-for-aot'
import { verifySource } from './aot-cases.mjs'

const nested = 'static-oop/no-nested-option'
const redundant = 'static-oop/no-redundant-option-check'
const imports = "import { Option as O } from 'static-oop-for-aot'"
const seedFor = original => Number(process.env.OPTION_FUZZ_SEED ?? original)

function random(seed) {
  return items => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return items[Math.floor(seed * items.length / 4294967296)]
  }
}

// Mark each expected report before stripping the markers for compilation.
// Compare ordered locations, including duplicates, and print the reproducing source.
function check(lines, rule, seed, oracle, dependency) {
  const clean = lines.map(line => line.replaceAll(/[§¤]/g, ''))
  const result = verifySource(clean.join('\n'), dependency)
  const predictions = oracle?.(result)
  const expected = lines.map((line, i) => {
    const markers = [...line.matchAll(/[§¤]/g)]
    if (predictions) assert.equal(predictions.get(i)?.length ?? 0, markers.length, line)
    return markers.flatMap((m, j) => {
      const truth = predictions ? predictions.get(i)[j] : m[0] === '§'
      if (truth === undefined) return []
      const point = [m.index + 1 - j, 2]
      if (rule === redundant) point.push(truth)
      return [point]
    })
  })
  const actual = lines.map(() => [])
  for (const d of result.messages.filter(d => d.ruleId === rule)) {
    const point = [d.column, d.severity]
    if (rule === redundant) {
      assert.match(d.message, /恒为 (true|false)/)
      point.push(d.message.includes('true'))
    }
    actual[d.line - 1].push(point)
  }
  const delta = []
  for (const [i, row] of expected.entries()) {
    if (JSON.stringify(row) !== JSON.stringify(actual[i]))
      delta.push({line: i + 1, source: clean[i], expected: row, actual: actual[i]})
  }
  console.log(rule, seed, expected.flat().length, 'expected,', delta.length, 'mismatched lines')
  assert.deepEqual(delta.slice(0, 8), [], String(seed))
}

test('nested Option checks declarations, instantiated signatures and inferred producers', () => {
  check([
    imports,
    "import { load, loadAsync, box, type Wrapped, type Remote } from './aot-sources.js'",
    'type Alias<T> = O<T>',
    'interface Example { value: §O<O<string>>; read(): §Alias<Alias<number>> }',
    'class State { field: §O<O<number>> = O.Some(O.Some(1)) }',
    'type Multiple = [§O<O<number>>, §O<O<boolean>>]',
    'type Layers = §O<O<O<O<string>>>>',
    'type Projected = §O<Remote["value"]>',
    'type Imported = §Wrapped<O<string>>',
    'type Constrained<T extends O<number>> = §O<T>',
    'type Mixed = §O<string | O<number> | undefined>',
    'type Separated = O<readonly O<number>[]>',
    'type Recursive = O<{ next: Recursive }>',
    'interface Fake<T> { tag: "Some"; value: T; isSome(): boolean }',
    'type Unrelated = O<Fake<O<number>>>',
    'function input(x: §O<O<number>>, y: O<number>, row: Remote, xs: O<number>[]) {',
    '  const a = §O.Some(y); const b = §O.None<O<number>>()',
    '  const c = §O.fromNullable(row.value); const d = §O.fromUndefined(xs.at(0))',
    '  const e = §y.map(n => O.Some(n)); const f = y.flatMap(n => O.Some(n))',
    '  const g = §load(); const h = §box(y); const i = §row.read()',
    '  const j = §O.Some(O.Some(O.Some(0)))',
    '  const k = §y.map(n => O.Some(n)).map(v => v)',
    '  const l = [§O.Some(y), §O.Some(y)]',
    '  if (y.isSome()) §O.Some(y); else §O.Some(y)',
    '  O.all([y, y]); O.Some([y]); O.Some({ field: y }); O.Some(O.P.Some(1))',
    '}',
    'function constrained<T extends O<number>>(item: T) { return §O.Some(item) }',
    'function open<T>(item: T) { return O.Some(item) }',
    'async function read() { return §await loadAsync() }',
    'function shadow(Option: { Some(x: number): Fake<number> }) { return O.Some(Option.Some(1)) }',
  ], nested, 'boundaries', undefined, [
    imports,
    'export type Wrapped<T> = O<T>',
    'export interface Remote { value: O<number>; read(): O<O<number>> }',
    'export declare function load(): O<O<string>>',
    'export declare function loadAsync(): Promise<O<O<string>>>',
    'export declare function box<T>(value: T): O<T>',
  ])
})

test('fuzz Option type trees against consecutive layers in the generated grammar', () => {
  const seed = seedFor(0xb02413)
  const pick = random(seed)
  const lines = [imports, "import * as Lib from 'static-oop-for-aot'",
    'type Wrap<T> = O<T>', 'interface Box<T> { value: T }',
    'interface Other<T> { tag: "Some"; value: T }']
  // A separator resets adjacency. Each run of two or more Options requires one report.
  for (let i = 0; i < 512; i++) {
    let text = pick(['number', 'string', 'boolean', 'null', 'undefined', 'never', 'unknown'])
    const groups = pick([1, 2, 3, 4])
    for (let j = 0; j < groups; j++) {
      if (j) text = pick(['Box<#>', 'readonly [#]', 'ReadonlyArray<#>', 'Other<#>',
        'ReadonlyMap<string, #>', '() => #', 'Promise<#>']).replace('#', text)
      const depth = pick([0, 1, 1, 2, 3, 4])
      for (let k = 0; k < depth; k++)
        text = pick(['O<#>', 'Wrap<#>', 'Lib.Option<#>', 'O<(#)>', 'O<# | null>']).replace('#', text)
      if (depth > 1) text = '§' + text
    }
    lines.push('type Generated' + i + ' = ' + text)
  }
  check(lines, nested, seed)
})

test('fuzz inferred Option producers and flatMap with a layer-count model', () => {
  const seed = seedFor(0x9e1adc)
  const pick = random(seed)
  const lines = [imports, 'declare function box<T>(n: T): O<T>']
  for (let i = 0; i < 384; i++) {
    let [expr, depth] = pick([['n', 0], ['x', 1], ['O.None<number>()', 1], ['x.getOr(n)', 0]])
    const count = pick([1, 2, 3, 4])
    for (let j = 0; j < count; j++) {
      const wrap = pick(['O.Some(#)', 'box(#)', 'O.fromNullable(#)', 'O.fromUndefined(#)',
        'x.map(() => #)', 'O.fromNull(#)', 'O.fromPredicate(#, () => flag)'])
      expr = wrap.replace('#', expr)
      depth++
      if (depth === 1 && pick([true, false])) expr = 'x.flatMap(() => ' + expr + ')'
    }
    lines.push(`function f${i}(x: O<number>, n: number, flag: boolean) { return ${depth > 1 ? '§' : ''}${expr} }`)
  }
  check(lines, nested, seed)
})

// Read the compiler's type at each probe in the nullable twin. Only the generated
// Option twin is checked for diagnostics. No production flow utility supplies the answer.
function nullablePredictions({program, source}) {
  const checker = program.getTypeChecker()
  const predictions = new Map()
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
        ['present', 'absent'].includes(node.expression.text)) {
      const type = checker.getTypeAtLocation(node.arguments[0])
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
      const reads = predictions.get(line) ?? []
      assert.ok(type.isUnion() || type.flags === ts.TypeFlags.Undefined ||
        type.flags === ts.TypeFlags.Number, checker.typeToString(type))
      reads.push(type.isUnion() ? undefined :
        (type.flags === ts.TypeFlags.Number) === (node.expression.text === 'present'))
      predictions.set(line, reads)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return predictions
}

test('fuzz paired control-flow graphs against TypeScript nullable narrowing', () => {
  const seed = seedFor(0x043ae1)
  const pick = random(seed)
  const lines = [imports,
    'declare function present(x: number | undefined): boolean',
    'declare function absent(x: number | undefined): boolean',
    'declare function stop(): never',
  ]
  const templates = [
    'if (G) { P } else { P } P',
    'if (G) return; P',
    'if (G) throw new Error(); P',
    'if (G) stop(); P',
    'const ok = G; if (!ok) return; P',
    'let ok = G; if (ok) { P }',
    'if (G) { P; X = Z; P }',
    'if (G) { if (flag) X = Z; P }',
    'if (G) { [X] = [Z]; P }',
    'if (G) { const read = () => P; X = Z; return read }',
    'if (G) return () => P',
    'if (G) { X = Y } else { X = Z } P',
    'if (flag) { if (G) return } else { throw new Error() } P',
    'return (G) && P',
    'return (G) || P',
    'return (G) ? P : P',
    'while (G) { P; X = Z } P',
    'while (G) { if (flag) break; X = Z } P',
    'do { X = Z } while (G); P',
    'for (const flag of flags) { if (G) continue; P }',
    'try { if (G) return } finally { P } P',
    'try { if (G) return } catch { return } P',
    'switch (true) { case G: P; break; default: P }',
  ]
  for (let i = 0; i < 768; i++) {
    const [x, y, signature] = pick([
      ['x', 'y', 'x: T, y: T'],
      ['r.x', 'r.y', 'r: {x: T, y: T}'],
      ['r[0]', 'r[1]', 'r: [T, T]'],
    ])
    const sense = pick([true, false])
    const second = pick([true, false])
    const byTag = pick([true, false])
    let guard = 'A'
    const size = pick([0, 1, 2, 3, 4, 5])
    for (let j = 0; j < size; j++) {
      const term = j === 0 ? pick(['B', 'flag']) : pick(['', '!']) + 'b' + j
      guard = pick(['!(#)', '(# && @)', '(@ || #)', '(# || @)', '(@ && #)'])
        .replace('#', guard).replace('@', term)
    }
    const body = templates[i % templates.length].replace('G', guard)
    const probes = [...body.matchAll(/P/g)].map(() => ({
      value: pick([x, x, x, y]), some: pick([true, false]), indexed: pick([true, false]),
    }))
    for (const boxed of [false, true]) {
      const type = boxed ? 'O<number>' : 'number | undefined'
      const test = (value, some) => {
        if (!boxed) return '(' + value + (some ? ' !== ' : ' === ') + 'undefined)'
        if (byTag) return '(' + value + '.tag === "' + (some ? 'Some' : 'None') + '")'
        return value + (some ? '.isSome()' : '.isNone()')
      }
      let index = 0
      const code = body.replace(/[ABPXYZ]/g, token => {
        if (token === 'X') return x
        if (token === 'Y') return y
        if (token === 'Z') return 'z'
        if (token === 'A') return test(x, sense)
        if (token === 'B') return test(y, second)
        const {value, some, indexed} = probes[index++]
        if (!boxed) return (some ? 'present(' : 'absent(') + value + ')'
        const name = some ? 'isSome' : 'isNone'
        return '§' + value + (indexed ? '["' + name + '"]' : '.' + name) + '()'
      })
      lines.push(`function f${i}_${boxed}(${signature.replaceAll('T', type)}, z: ${type}, flag: boolean, b1: boolean, b2: boolean, b3: boolean, b4: boolean, flags: boolean[]) { ${code} }`)
    }
  }
  check(lines, redundant, seed, nullablePredictions)
})

test('fuzz factory results against both runtime outcomes of each conditional', () => {
  const seed = seedFor(0x3911ef)
  const pick = random(seed)
  const lines = [imports]
  const factory = () => {
    const name = pick(['Some', 'None', 'fromNull', 'fromNullable', 'fromUndefined'])
    const value = pick([null, undefined, 0, -1, false, true, '', 'text'])
    const arg = name === 'None' ? '' : String(JSON.stringify(value))
    return {code: `O.${name}(${arg})`, some: Option[name](value).isSome()}
  }
  for (let i = 0; i < 320; i++) {
    const a = factory()
    const b = factory()
    const [method, matches] = pick([['v.isSome()', true], ['v.isNone()', false],
      ['v.tag === "Some"', true], ['"None" !== v.tag', true], ['Object.is(v.tag, "None")', false]])
    const marker = a.some !== b.some ? '' : a.some === matches ? '§' : '¤'
    lines.push(`function f${i}(flag: boolean) { const x: O<unknown> = flag ? ${a.code} : ${b.code}; const v = x; return ${marker}${method} }`)
  }
  check(lines, redundant, seed)
})
