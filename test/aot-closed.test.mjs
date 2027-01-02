import {test} from 'node:test'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import ts from 'typescript'
import {Linter} from 'eslint'
import {staticOop} from 'static-oop-for-aot'

function diagnose(source, rule, options = {}) {
  const file = resolve('test/closed.ts')
  const compiler = {
    module: ts.ModuleKind.NodeNext,
    target: ts.ScriptTarget.ES2023,
    lib: ['lib.es2024.d.ts'],
    strict: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    types: [],
    noEmit: true,
  }
  const host = ts.createCompilerHost(compiler)
  const load = host.getSourceFile
  const parsed = ts.createSourceFile(file, source, compiler.target, true)
  host.getSourceFile = (name, ...args) => resolve(name) === file ? parsed : load(name, ...args)
  const program = ts.createProgram([file], compiler, host)
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d => d.messageText), [])
  return new Linter().verify(
    source,
    staticOop({rules: 'all', parserOptions: {programs: [program]}, ...options}),
    file,
  ).filter(item => rule === undefined || item.ruleId === rule)
}

function verify(source, options = {}) {
  return diagnose(source, 'static-oop/closed-world', options)
}

const wrap = body =>
  'export class Sample {private constructor(){} public static run():number{' + body + '}}'

test('closed world rejects unlisted library members and accepts listed ones', () => {
  assert.equal(verify(wrap('return Math.max(1,2)')).length, 0)
  assert.equal(verify(wrap('return [1,2].slice().length')).length, 0)
  assert.equal(verify(wrap('JSON.parse("1");return 1')).length > 0, true)
  assert.equal(verify(wrap('return Object.keys({a:1}).length')).length > 0, true)
})

test('whitelist extends a whole library or a member list', () => {
  assert.equal(verify(wrap('JSON.parse("1");return 1'), {whitelist: {JSON: true}}).length, 0)
  assert.equal(verify(wrap('JSON.parse("1");return 1'), {whitelist: {JSON: ['parse']}}).length, 0)
  assert.equal(verify(wrap('JSON.parse("1");return 1'), {whitelist: {JSON: ['stringify']}}).length > 0, true)
  assert.equal(verify(wrap('return [1,2].slice().length'), {whitelist: {JSON: true}}).length, 0)
  assert.equal(verify(wrap('Object.fromEntries([["a",1]]);return 1'), {whitelist: {Object: true}}).length, 0)
  assert.equal(verify(wrap('const a:number[]=[1,2];a.reduce((sum:number,n:number):number=>sum+n,0);a.reduceRight((sum:number,n:number):number=>sum+n,0);a.toString();a.toLocaleString();return 1')).length, 0)
  assert.equal(verify(wrap('const a:number[]=[1];a.toReversed();a.toSorted();a.toSpliced(0,1);a.with(0,2);return 1')).length, 0)
  assert.equal(verify(wrap('const s:string="x";s.search("x");s.normalize();s.isWellFormed();s.toWellFormed();return 1')).length, 0)
})

test('closed world allows the TypeScript compiler API by default', () => {
  const source = "import ts from 'typescript'\n" + wrap('return ts.SyntaxKind.Identifier')
  assert.equal(verify(source).length, 0)
})

test('closed world accepts default exports with allowed syntax', () => {
  assert.equal(verify('export default class Sample {private constructor(){}}').length, 0)
  assert.equal(verify('export default 1').length, 0)
  assert.equal(verify('export default function sample():number{return 1}').length, 0)
  assert.equal(verify('export default 1 as number').length > 0, true)
})

test('closed world allows declare modifiers by default', () => {
  for (const source of [
    'export declare class Sample {private constructor(); public readonly value:number; public static read():number}',
    'export declare abstract class Sample {private readonly value:number; public abstract read():number}',
    'export declare enum State {Ready, Done}',
    'declare const value:number;\n' + wrap('return value'),
    'export class Sample {private constructor(){} public declare readonly value:number; public static read(input:Sample):number{return input.value}}',
  ]) assert.deepEqual(verify(source), [])
})

test('declare classes pass the complete preset', () => {
  const source = 'export declare class Sample {private constructor(); public readonly value:number; public static read():number}'
  assert.deepEqual(diagnose(source, undefined), [])
})

test('syntaxWhitelist extends syntax kinds while preserving the built-in set', () => {
  const source = 'type Value = number | string\n' + wrap('return Math.max(1,2)')
  const syntaxWhitelist = [ts.SyntaxKind.TypeAliasDeclaration, ts.SyntaxKind.UnionType]
  assert.deepEqual(verify(source).map(item => [item.line, item.column]), [[1,1], [1,14]])
  assert.deepEqual(verify(source, {syntaxWhitelist}), [])
  assert.deepEqual(verify(source, {syntaxWhitelist: [ts.SyntaxKind.TypeAliasDeclaration]}).map(item => [item.line, item.column]), [[1,14]])
  assert.deepEqual(verify(source, {syntaxWhitelist: []}), verify(source))
  assert.deepEqual(verify(source).map(item => [item.line, item.column]), [[1,1], [1,14]])
  assert.equal(diagnose(source, 'static-oop/no-type-alias', {syntaxWhitelist}).length, 1)
})

test('syntaxWhitelist composes with semantic rule switches in the complete preset', () => {
  const source = 'export type Value = number | string\n' + wrap('return Math.max(1,2)')
  assert.deepEqual(diagnose(source, undefined, {
    syntaxWhitelist: [ts.SyntaxKind.TypeAliasDeclaration, ts.SyntaxKind.UnionType],
    rules: {'static-oop/no-type-alias': false, 'static-oop/no-union': false},
  }), [])
})

test('public configuration types accept syntaxWhitelist', () => {
  const source = [
    "import ts from 'typescript'",
    "import {staticOop} from 'static-oop-for-aot'",
    'export class Configuration {private constructor(){} public static create():void{',
    'staticOop({syntaxWhitelist:[ts.SyntaxKind.TypeAliasDeclaration,ts.SyntaxKind.UnionType]})',
    '}}',
  ].join('\n')
  assert.deepEqual(diagnose(source, undefined, {whitelist: {'static-oop-for-aot': true}}), [])
})

test('syntaxWhitelist checks children and library symbols independently', () => {
  const syntaxWhitelist = [ts.SyntaxKind.ModuleDeclaration, ts.SyntaxKind.ModuleBlock]
  const source = 'namespace Hidden {export class Item {private constructor(){}}}'
  assert.deepEqual(verify(source, {syntaxWhitelist}), [])
  const nested = 'namespace Hidden {export type Value = number | string}'
  assert.deepEqual(verify(nested, {syntaxWhitelist}).map(item => [item.line, item.column]), [[1,19], [1,39]])
  const library = 'namespace Hidden {export class Item {private constructor(){} public static read():number{return Object.keys({a:1}).length}}}'
  assert.equal(verify(library, {syntaxWhitelist}).length > 0, true)
  assert.deepEqual(verify(library, {syntaxWhitelist, whitelist: {Object: ['keys']}}), [])
})

test('syntaxWhitelist supports restricted operators and contextual node forms', () => {
  const coalesce = wrap('const xs:number[]=[];return xs[0] ?? 0')
  assert.deepEqual(verify(coalesce, {syntaxWhitelist: [ts.SyntaxKind.QuestionQuestionToken]}), [])
  const keyed = 'class Item {private readonly value:number=1}\n' +
    'export class Sample {private constructor(){} public static read<T extends Item,K extends keyof T>(item:T,key:K):T[K]{return item[key]}}'
  assert.equal(verify(keyed).length > 0, true)
  assert.deepEqual(verify(keyed, {syntaxWhitelist: [ts.SyntaxKind.KeyOfKeyword]}), [])
  const voidResult = 'export class Sample {private constructor(){} public static run():void{return void 1}}'
  assert.deepEqual(verify(voidResult, {syntaxWhitelist: [ts.SyntaxKind.VoidExpression]}), [])
  const standalone = 'function read():number{return 1}'
  assert.deepEqual(verify(standalone, {syntaxWhitelist: [ts.SyntaxKind.FunctionDeclaration]}), [])
})

test('syntaxWhitelist applies to JSDoc import nodes', () => {
  for (const [comment, kind] of [
    ["/** @type {import('static-oop-for-aot').Option<number>} */", ts.SyntaxKind.ImportType],
    ["/** @import {Option} from 'static-oop-for-aot' */", ts.SyntaxKind.JSDocImportTag],
  ]) {
    const source = comment + '\n' + wrap('return 1')
    assert.equal(verify(source).length, 1)
    assert.deepEqual(verify(source, {syntaxWhitelist: [kind]}), [])
  }
})

test('syntaxWhitelist also applies without a TypeScript program', () => {
  const source = 'type Value = number | string'
  const lint = options => new Linter().verify(source, staticOop({typed: false, ...options}), 'sample.ts')
    .filter(item => item.ruleId === 'static-oop/closed-world' || item.fatal)
  assert.equal(lint({}).length, 2)
  assert.deepEqual(lint({syntaxWhitelist: [ts.SyntaxKind.TypeAliasDeclaration, ts.SyntaxKind.UnionType]}), [])
})

test('closed world rejects unlisted syntax kinds', () => {
  const namespaced = 'namespace Hidden {export class Item {private constructor(){}}}'
  assert.equal(verify(namespaced).length > 0, true)
  const args = wrap('return arguments.length')
  assert.equal(verify(args).length > 0, true)
  assert.equal(verify(wrap('const xs:number[]=[];return xs[0] ?? 0')).length > 0, true)
  const dynamic = [
    "import {Option} from 'static-oop-for-aot'",
    'export class Sample {private constructor(){} public static async run():Promise<unknown>{return import(\'@bloodyowl/boxed\')}}',
  ].join('\n')
  assert.equal(verify(dynamic).length > 0, true)
  assert.equal(verify(wrap('void this.run();return 1')).length, 0)
  const voidResult = 'export class Sample {private constructor(){} public static run():void{return void 1}}'
  assert.equal(verify(voidResult).length > 0, true)
  const awaited = [
    'export class Sample {private constructor(){} public static async value():Promise<number>{return 1} public static async run():Promise<number>{return await this.value()}}',
  ].join('\n')
  assert.equal(verify(awaited).length, 0)
})

test('closed world accepts remaining arithmetic and logical assignment operators', () => {
  assert.equal(verify(wrap('let n:number=2;n*=3;n/=3;n%=5;n**=2;return n')).length, 0)
  assert.equal(verify('export class Sample {private constructor(){} public static run(flag:boolean):boolean{let next:boolean=flag;next&&=true;next||=false;return next}}').length, 0)
})

test('closed world accepts bitwise operators and type-only imports', () => {
  assert.equal(verify(wrap('return (1 & 3) | (4 ^ 1)')).length, 0)
  assert.equal(verify(wrap('return ~1 + (8 >> 1) + (1 << 2) + (7 >>> 1)')).length, 0)
  const typed = [
    "import type {Option} from 'static-oop-for-aot'",
    'export class Sample {private constructor(){}',
    'public static run(value:Option<number>):Option<number>{return value}',
    '}',
  ].join('\n')
  assert.equal(verify(typed).length, 0)
  const named = [
    "import {type Option} from 'static-oop-for-aot'",
    'export class Sample {private constructor(){}',
    'public static run(value:Option<number>):Option<number>{return value}',
    '}',
  ].join('\n')
  assert.equal(verify(named).length, 0)
})

test('boolean operands reject truthiness checks used as null tests', () => {
  const lint = source => diagnose(source, 'static-oop/boolean-operands')
  assert.equal(lint(wrap('return true && false ? 1 : 0')).length, 0)
  assert.equal(lint(wrap('return 1 && 2 ? 1 : 0')).length > 0, true)
  assert.equal(lint('export class Sample {private constructor(){} public static run(xs:readonly number[]):number{if(xs[0])return 1;return 0}}').length > 0, true)
  assert.equal(lint('export class Sample {private constructor(){} public static run(flag:boolean):boolean{let next:boolean=flag;next||=true;return next}}').length, 0)
})

test('module re-exports are accepted and local export lists stay rejected', () => {
  const allowed = [
    "export {Option} from 'static-oop-for-aot'",
    'export class Sample {private constructor(){}}',
  ].join('\n')
  assert.equal(verify(allowed).length, 0)
  assert.equal(diagnose(allowed, 'static-oop/named-exports').length, 0)
  const star = [
    "export * from 'static-oop-for-aot'",
    'export class Sample {private constructor(){}}',
  ].join('\n')
  assert.equal(verify(star).length, 0)
  assert.equal(diagnose(star, 'static-oop/declarations').length, 0)
  const boxed = "export {Option} from '@bloodyowl/boxed'\nexport class Sample {private constructor(){}}"
  assert.equal(verify(boxed).length > 0, true)
  const local = 'class Sample {private constructor(){}}\nexport {Sample}'
  assert.equal(diagnose(local, 'static-oop/named-exports').length > 0, true)
})

test('closed world accepts project symbols and convention libraries', () => {
  const source = [
    "import {CheckedException,Option} from 'static-oop-for-aot'",
    'class Failure extends CheckedException {private readonly kind:number=1}',
    'class Jobs {',
    'private constructor(){}',
    '/** @throws {Failure} */',
    'public static fail():void{throw new Failure()}',
    '}',
    'export class Sample {private constructor(){}',
    'public static run():number{const a:number[]=[1];return Option.fromUndefined(a[0]).getOr(0)}',
    '}',
  ].join('\n')
  assert.equal(verify(source).length, 0)
})
