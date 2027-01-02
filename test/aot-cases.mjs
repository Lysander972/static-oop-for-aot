import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import ts from 'typescript'
import {Linter} from 'eslint'
import {staticOop, StaticDispatch} from 'static-oop-for-aot'

const file = resolve('test/sample.ts')
export function verify(cases, rule, definitions, dependency, sharedDispatch = true, unique = true) {
  const lines = [...definitions, 'export class Examples { private constructor() {}']
  const expected = new Set()
  const names = new Map()
  for (const [name, method, reject] of cases) {
    const line = lines.push('public static ' + name + method)
    names.set(line,name)
    if (reject) expected.add(name)
  }
  const text = [...lines, '}'].join('\n')
  const {program, messages, source} = verifySource(text, dependency, names)
  const diagnostics = messages.filter(m=>m.ruleId === rule)
  const found = new Set(diagnostics.map(m=>names.get(m.line) ?? 'outside '+m.line))
  if (unique) assert.equal(diagnostics.length,found.size,rule+' duplicate reports')
  if (sharedDispatch && rule === StaticDispatch.rule) {
    const compiler = []
    const checker = program.getTypeChecker()
    function walk(node) {
      if (StaticDispatch.violates(node,()=>checker)) {
        const point=source.getLineAndCharacterOfPosition(node.getStart())
        compiler.push([point.line+1,point.character+1])
      }
      ts.forEachChild(node,walk)
    }
    walk(source)
    assert.deepEqual(compiler,diagnostics.map(m=>[m.line,m.column]))
  }
  const missing = [...expected].filter(n=>!found.has(n))
  const unexpected = [...found].filter(n=>!expected.has(n))
  assert.equal(names.size, cases.length)
  assert.equal(new Set(names.values()).size, cases.length)
  console.log(rule, cases.length, 'cases,', expected.size, 'expected diagnostics,', missing.length, 'missed,', unexpected.length, 'unexpected')
  assert.deepEqual({missing,unexpected},{missing:[],unexpected:[]},rule+' missed '+missing.join(', ')+' unexpected '+unexpected.join(', '))
  return diagnostics
}

export function verifySource(text, dependency, names = new Map()) {
  const options = {module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2023,
    lib: ['lib.es2024.d.ts'],
    strict: true, noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true, types: [], noEmit: true}
  const host = ts.createCompilerHost(options)
  const load = host.getSourceFile
  const source = ts.createSourceFile(file, text, options.target, true)
  const module = resolve('test/aot-sources.ts')
  const exists=host.fileExists
  if(dependency)host.fileExists=name=>resolve(name)===module||exists(name)
  host.getSourceFile = (name,...args) => resolve(name) === file ? source :
    dependency&&resolve(name)===module?ts.createSourceFile(name,dependency.join('\n'),options.target,true):load(name,...args)
  const program = ts.createProgram(dependency?[file,module]:[file], options, host)
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d =>
    [d.file && names.get(d.file.getLineAndCharacterOfPosition(d.start).line+1), d.code, d.messageText]),[])
  const messages = new Linter().verify(text, staticOop({rules:'all',parserOptions:{programs:[program]}}),file)
  assert.deepEqual(messages.filter(m=>m.fatal),[])
  return {program, messages, source}
}

// Execute only the closed, generated test bodies with deterministic values.
export function observe(body,flag,key='entry') {
  const fail = () => {throw fail}
  try {
    const result = Function('fail','ok','flag','key',body)(fail,()=>{},flag,key)
    if(Array.isArray(result))for(let i=0;i<result.length;i++)if(!(i in result))return true
    return Array.isArray(result) && Object.keys(result).length !== result.length
  } catch(error) {
    if(error !== fail) throw error
    return true
  }
}
export function generated(name,body,typed) {
  const outcomes = [false,true].map(flag=>observe(body,flag))
  return [name,'(fail:()=>void,ok:()=>void,flag:boolean,key:string):void{'+typed+'}',outcomes.some(Boolean)]
}

export const temporalTypes = [
  "import {CheckedException} from 'static-oop-for-aot'",
  'class Failure extends CheckedException {private readonly id=1}',
  'class Work {',
  'private constructor(){}',
  '/** @throws {Failure} */',
  'public static fail():void{throw new Failure()}',
  'public static ok():void{}',
  '}',
]
export function temporal(cases,name,body) {
  const typed=body.replace('new Map()','new Map<string,()=>void>()')
    .replace(/const a=\[/g,'const a:(()=>void)[]=[')
    .replaceAll(/\b(fail|ok)\b/g,'Work.$1')
  cases.push(generated(name,body,typed))
}
