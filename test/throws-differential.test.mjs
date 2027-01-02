import assert from 'node:assert/strict'
import {test} from 'node:test'
import {verifySource} from './aot-cases.mjs'

const checked = 'static-oop/checked-exceptions'
const redundant = 'static-oop/no-redundant-throws'
const definitions = [
  "import {CheckedException, UncheckedException, Option} from 'static-oop-for-aot'",
  'class Failure extends CheckedException {}',
  'class Read extends Failure {}',
  'class Detail extends Read {}',
  'class Write extends Failure {}',
  'class Other extends CheckedException {}',
  'class Bug extends UncheckedException {}',
  'class Panic extends Bug {}',
  'function execute(fn: () => void) { fn() }',
]

// Independent finite model. Each bit represents one possible concrete exception.
// No production type checker or exception analysis contributes to the oracle.
const masks = {Failure: 15, Read: 6, Detail: 4, Write: 8, Other: 16, Bug: 96, Panic: 64,
  Parent: 384, Child: 256}
const types = ['Failure', 'Read', 'Detail', 'Write', 'Other', 'Bug', 'Panic']
const checkedBits = 31 | masks.Parent
function mask(name) {
  assert.ok(Object.hasOwn(masks, name), 'Unknown exception in oracle: ' + name)
  return masks[name]
}
const union = names => names.reduce((bits, name) => bits | mask(name), 0)
const covers = (bits, name) => (bits & mask(name)) === mask(name)
const widest = names => [...new Set(names)].filter(name =>
  !names.some(other => other !== name && covers(masks[other], name)))
const missing = name => '缺少覆盖 ' + name + ' 的 @throws 声明。'
const unused = name => '多余的 @throws 声明 ' + name + '。'
const widened = name => '重写方法 read 不能新增基类或接口未声明的受检异常 ' + name + '。'

function random(seed) {
  return values => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return values[Math.floor(seed * values.length / 4294967296)]
  }
}

function scenario() {
  const lines = [...definitions]
  const expected = []
  const emit = text => lines.push(text)
  const report = (line, token, message, rule = checked) => {
    const col = lines[line - 1].indexOf(token) + 1
    assert.ok(col > 0)
    expected.push([line, col, rule, message])
  }
  function tags(names) {
    if (!names.length) return []
    emit('/**')
    const positions = names.map(name => emit(' * @throws {' + name + '}'))
    emit(' */')
    return positions
  }
  function method(code, declared, escaping, overrides = [], bases = []) {
    const positions = tags(declared)
    const start = emit(code)
    for (const name of widest(escaping)) {
      if ((mask(name) & checkedBits) && !covers(union(declared), name))
        report(start, code, missing(name))
    }
    const needed = [...escaping, ...overrides]
    declared.forEach((name, index) => {
      const hidden = declared.indexOf(name) !== index || !widest(declared).includes(name)
      if (hidden || !needed.some(actual => covers(masks[name], actual)))
        report(positions[index], name, unused(name), redundant)
      if (!hidden && (mask(name) & checkedBits) && bases.some(base => !covers(union(base), name)))
        report(positions[index], name, widened(name))
    })
  }
  function verify(label, dependency) {
    const {messages} = verifySource(lines.join('\n'), dependency)
    const actual = messages.filter(m => m.ruleId === checked || m.ruleId === redundant)
      .map(m => [m.line, m.column, m.ruleId, m.message])
    // Subtract counts, not sets. A second occurrence at one position is an error too.
    const delta = new Map()
    function count(row, sign) {
      const key = JSON.stringify(row)
      delta.set(key, (delta.get(key) ?? 0) + sign)
    }
    expected.forEach(row => count(row, 1))
    actual.forEach(row => count(row, -1))
    const diff = {missing: [], unexpected: []}
    for (const [key, n] of delta) {
      if (!n) continue
      const row = JSON.parse(key)
      const bucket = n > 0 ? diff.missing : diff.unexpected
      bucket.push([Math.abs(n), ...row, lines.slice(row[0] - 1, row[0] + 5)])
    }
    const countRows = rows => rows.reduce((sum, [n]) => sum + n, 0)
    console.log(label, 'expected', expected.length, 'actual', actual.length,
      'missing', countRows(diff.missing), 'unexpected', countRows(diff.unexpected))
    assert.deepEqual(diff, {missing: [], unexpected: []})
  }
  return {emit, tags, method, report, verify}
}

function body(names) {
  return names.map((name, i) => 'if (n === ' + i + ') throw new ' + name + '()').join('; ')
}

test('throws differential: generated method bodies, catches, rethrows and tag permutations', () => {
  const pick = random(0x74aa13)
  const {emit, method, verify} = scenario()
  emit('class Cases {')
  for (let i = 0; i < 512; i++) {
    const list = () => Array.from({length:pick([0, 1, 2, 3, 4])}, () => pick(types))
    const thrown = list()
    let escaping = thrown
    let code = body(thrown)
    switch (pick(['body', 'body', 'rethrow', 'catch', 'wrap', 'finally', 'callback'])) {
      case 'rethrow':
        code = 'try {' + code + '} catch(e) { throw e }'
        break
      case 'catch':
        if (!thrown.length) break
        code = 'try {' + code + '} catch(e) { ' + widest(thrown).map(name =>
          'if (e instanceof ' + name + ') return; else ').join('') + '{ throw e } }'
        escaping = []
        break
      case 'wrap': {
        if (!thrown.length) break
        const next = pick(types)
        code = 'try {' + code + '} catch(e) { ' + widest(thrown).map(name =>
          'if (e instanceof ' + name + ') throw new ' + next + '(); else ').join('') + '{ throw e } }'
        escaping = [next]
        break
      }
      case 'finally': {
        const next = pick(types)
        code = 'try {' + code + '} finally { if (n < 0) throw new ' + next + '() }'
        escaping = [...thrown, next]
        break
      }
      case 'callback':
        code = 'execute(() => {' + code + '})'
        break
    }
    const declared = pick([list(), [], widest(escaping), [...escaping].reverse(), [pick(types)]])
    method(pick(['', 'static ']) + 'case' + i + '(n: number): void {' + code + '}', declared, escaping)
  }
  method('pass() { try { throw new Panic() } catch(e) { throw e } }', ['Bug'], ['Panic'])
  method('mixed() { try { throw new Bug() } catch(e) { if (e instanceof Read) return; else { throw e } } }',
    ['Bug'], ['Bug'])
  method('cleanup() { try { throw new Detail() } finally { throw new Other() } }',
    ['Read', 'Other'], ['Other'])
  method('suppress() { try { throw new Detail() } finally { return } }', [], [])
  emit('}')
  verify('512 bodies, seed 0x74aa13')
})

test('throws differential: inherited contracts, overrides, callbacks and concrete receivers', () => {
  const pick = random(0x88cd51)
  const {emit, tags, method, verify} = scenario()
  const calls = [
    'x.read()', 'x["read"]()', 'const f = x.read; f()', 'const {read: f} = x; f()',
    'x.read.call(x)', 'x.read.apply(x, [])', 'const f = x.read.bind(x); f()',
    'execute(x.read)', 'const a: (() => void)[] = [x.read]; for (const f of a) f()',
    'const f: () => void = x.read; f()', 'const f = () => x.read(); f()',
    'Option.fromUndefined(x.read).tapSome(f => f())',
    'Option.fromUndefined(x.read).tapSome(f => { void f })',
  ]
  const contracts = [[], ['Failure'], ['Read'], ['Detail'], ['Other'], ['Write'], ['Bug']]
  for (let i = 0; i < 96; i++) {
    const parent = pick(contracts)
    const child = pick(contracts)
    const kind = pick(['interface', 'abstract', 'default'])
    const base = 'Base' + i
    const impl = 'Impl' + i
    emit((kind === 'interface' ? 'interface ' : 'abstract class ') + base + ' {')
    if (kind === 'default') method('read(): void {}', parent, [], child)
    else {
      tags(parent)
      emit((kind === 'abstract' ? 'abstract ' : '') + 'read(): void')
    }
    emit('}')
    emit('class ' + impl + (kind === 'interface' ? ' implements ' : ' extends ') + base + ' {')
    method('read(): void {' + (child.length ? 'throw new ' + child[0] + '()' : '') + '}',
      child, child, [], [parent])
    emit('}')
    emit('class Calls' + i + ' {')
    for (const [j, call] of calls.entries()) {
      const concrete = pick([true, false])
      const escaping = call.includes('void f') ? [] : concrete ? child : parent
      const declared = pick([escaping, [], pick(contracts)])
      method('call' + j + '(x: ' + (concrete ? impl : base) + ') {' + call + '}', declared, escaping)
    }
    emit('}')
  }
  verify('96 hierarchies, ' + 96 * calls.length + ' calls, seed 0x88cd51')
})

test('throws differential: overloads, subtype constraints, inherited and structural implementations', () => {
  const {emit, tags, method, report, verify} = scenario()
  const pick = random(0x51fabc)
  const choices = [[], ['Read'], ['Other'], ['Detail'], ['Write']]
  for (let i = 0; i < 96; i++) {
    const a = pick(choices)
    const b = pick(choices)
    const overloads = [['string', '"file"', a], ['number', '7', b]]
    if (pick([true, false])) overloads.reverse()
    emit('interface Port' + i + ' {')
    for (const [type, , contract] of overloads) {
      tags(contract)
      emit('read(value: ' + type + '): void')
    }
    emit('}')
    emit('class Reader' + i + ' implements Port' + i + ' {')
    for (const [type, , contract] of [...overloads].reverse()) {
      tags(contract)
      emit('read(value: ' + type + '): void')
    }
    emit('read(value: string | number): void {' + overloads.map(([type, , contract]) =>
      contract.length ? 'if (typeof value === "' + type + '") throw new ' + contract[0] + '();' : '').join('') + '}')
    emit('}')
    emit('class Client' + i + ' {')
    for (const [type, arg, contract] of overloads) {
      for (const receiver of ['Port', 'Reader']) {
        const call = pick(['x.read', 'const f = x.read; f'])
        method(type + receiver + '(x: ' + receiver + i + ') {' + call + '(' + arg + ')}',
          pick([[], contract, pick(choices)]), contract)
      }
    }
    emit('}')
  }
  emit('interface Silent { read(): void }')
  emit('class Loud {')
  method('read(): void { throw new Detail() }', ['Detail'], ['Detail'])
  emit('}')
  report(emit('class Adopt extends Loud implements Silent {}'), 'Silent', widened('Detail'))
  report(emit('const structural: Silent = new Loud()'), 'new Loud', widened('Detail'))
  emit('interface Copy extends Silent {')
  report(tags(['Read'])[0], 'Read', widened('Read'))
  emit('read(): void')
  emit('}')
  emit('abstract class Abstract implements Silent {')
  report(tags(['Detail'])[0], 'Detail', widened('Detail'))
  emit('abstract read(): void')
  emit('}')
  emit('interface Quiet { read(): void }')
  emit('class Both implements Quiet, Silent {')
  method('read(): void { throw new Read() }', ['Read'], ['Read'], [], [[], []])
  emit('}')
  verify('96 overload sets, seed 0x51fabc')
})

test('throws differential: cross-file overrides, constructors, accessors and signature duplicates', () => {
  const {emit, tags, report, method, verify} = scenario()
  const dependency = [
    "import {CheckedException} from 'static-oop-for-aot'",
    'export class Parent extends CheckedException {}',
    'export class Child extends Parent {}',
    'export class Remote {',
    '/** @throws {Parent} */',
    'read(): void {}',
    '}',
    'export interface Port {',
    '/** @throws {Parent} */',
    'read(): void',
    '}',
  ]
  emit("import {Remote, Port, Parent, Child} from './aot-sources.js'")
  emit('class Local extends Remote implements Port {')
  method('read(): void { throw new Child() }', [], ['Child'])
  emit('}')
  emit('class LocalBase {')
  method('read(): void {}', ['Read'], [], ['Detail'])
  emit('}')
  emit('class Missing extends LocalBase {')
  method('read(): void { throw new Detail() }', [], ['Detail'])
  emit('}')
  emit('interface IO {')
  const labels = tags(['Read', 'Read', 'Detail'])
  report(labels[1], 'Read', unused('Read'), redundant)
  report(labels[2], 'Detail', unused('Detail'), redundant)
  emit('read(): void')
  emit('}')
  emit('class Resource {')
  tags(['Read'])
  emit('constructor(path: string)')
  tags(['Other'])
  emit('constructor(index: number)')
  emit('constructor(key: string | number) { if (typeof key === "string") throw new Detail(); else throw new Other() }')
  method('get value(): number { throw new Detail() }', ['Read'], ['Detail'])
  method('set value(v: number) { throw new Write() }', ['Write'], ['Write'])
  emit('}')
  emit('class Uses {')
  method('port(x: Port) { const f = x.read; f() }', ['Parent'], ['Parent'])
  method('base(x: Remote) { x.read() }', [], ['Parent'])
  method('portCallback(x: Port) { execute(x.read) }', [], ['Parent'])
  method('get(x: Resource) { return x.value }', [], ['Read'])
  method('set(x: Resource) { x.value = 1 }', ['Read'], ['Write'])
  method('byPath() { new Resource("abc") }', ['Read'], ['Read'])
  method('byIndex() { new Resource(12) }', [], ['Other'])
  emit('}')
  verify('cross-file contracts and member kinds', dependency)
})
