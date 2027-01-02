import assert from 'node:assert/strict'
import {test} from 'node:test'
import {resolve} from 'node:path'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
import {Linter} from 'eslint'
import plugin,{staticOop,StaticDispatch} from 'static-oop-for-aot'

// The marker is the expected start of the diagnostic. Remove it before compilation.
const shared = [
  "import {CheckedException,Option} from 'static-oop-for-aot'",
  'export enum Mode { First, Second }',
  'export interface RecordValue {readonly id:number}',
  'class Failure extends CheckedException {private readonly kind:number=1}',
  'class Jobs {',
  'private constructor(){}',
  '/** @throws {Failure} */',
  'public static fail():void{throw new Failure()}',
  'public static ok():void{}',
  '}',
  'class Actor {private readonly value:number=1;public read():number{return this.value} public pure(this:void):number{return 1} public set score(n:number){this.store(n)} private store(n:number):number{return n}}',
  'interface Write {(target:object, source:object):object}',
  'interface Writable {read:()=>number}',
  'interface Methods {read():number}',
  'interface Stable {readonly read:()=>number}',
  'interface Copier {readonly assign:Write}',
  'interface MutableCopier {assign:Write}',
  'interface Bag {readonly put:Write}',
  'class Other {private constructor(){} public static assign(target:object,source:object):object{return target===source?source:target}}',
  'export class Examples {private constructor(){}',
]

const allowed = [
  'public static savedHead():void{const a:(()=>void)[]=[Jobs.ok,Jobs.fail];const f:Option<()=>void>=Option.fromUndefined(a[0]);a.reverse();f.tapSome((fn:()=>void):void=>{fn()})}',
  'public static restAppend():number{const a:number[]=[1,2];const [,...r]:number[]=a;r[1]=7;return r.length}',
  'public static savedWriter(a:Actor):void{const ops:Write[]=[Other.assign,Object.assign];const f:Option<Write>=Option.fromUndefined(ops[0]);ops.reverse();f.tapSome((put:Write):void=>{put(a,{read:():number=>7})})}',
  'public static factory():void{const pick=(x:boolean):(()=>void)=>{if(x)return Jobs.fail;return Jobs.ok};pick(false)()}',
  'public static safeTail(flag:boolean):void{const xs:(()=>void)[]=[Jobs.fail,Jobs.ok];if(flag)xs.push(Jobs.ok);Option.fromUndefined(xs.slice(-1)[0]).tapSome((fn:()=>void):void=>{fn()})}',
  'public static safeSlice(flag:boolean):number{const xs:number[]=[1,2];if(flag)xs.push(3);const ys:number[]=xs.slice(-2,1);ys[0]=4;return ys.length}',
  'public static copyGuard(flag:boolean):void{const xs:(()=>void)[]=[Jobs.fail];if(flag)xs.pop();const ys:(()=>void)[]=Array.from(xs);if(!flag)ys.pop();Option.fromUndefined(ys.pop()).tapSome((fn:()=>void):void=>{fn()})}',
  'public static direct(a:Actor):number{return a.read()}',
  'public static bound(a:Actor):number{const f:()=>number=a.read.bind(a);return f()}',
  'public static pure(a:Actor):number{const f:()=>number=a.pure;return f()}',
  'public static compatible(a:Actor):number{return a.read.apply(new Actor(),[])}',
  'public static abstractView(a:Actor):Methods{return a}',
  'public static readonlyView(a:Actor):Stable{return a}',
  'public static typed(a:Actor):void{const put:Write=Object.assign;put(a,{score:3})}',
  'public static pass(put:Write,a:Actor):void{put(a,{read:():number=>9})}',
  'public static benign(a:Actor):void{Examples.pass(Other.assign,a)}',
  'public static savedWrite(a:Actor):void{const later=():void=>Examples.pass(Object.assign,a);void later}',
  'public static mutuallyExclusive(a:Actor,flag:boolean):void{let put:Write=Other.assign;if(flag)put=Object.assign;if(!flag)put(a,{read:():number=>9})}',
  'public static removeBeforeVisit():void{const a:(()=>void)[]=[Jobs.ok,Jobs.fail];a.forEach((fn:()=>void,i:number):void=>{if(i===0)a.pop();fn()})}',
  'public static replaceBeforeCall():void{const a:(()=>void)[]=[Jobs.fail];const run=():void=>{Option.fromUndefined(a[0]).tapSome((fn:()=>void):void=>{fn()})};a[0]=Jobs.ok;run()}',
  'public static replaceMapBeforeCall():void{const m:Map<string,()=>void>=new Map();m.set("k",Jobs.fail);const run=():void=>{Option.fromUndefined(m.get("k")).tapSome((fn:()=>void):void=>{fn()})};m.set("k",Jobs.ok);run()}',
  'public static distinct():void{const f:()=>void=Jobs.fail.bind(undefined);const g:()=>void=Jobs.fail.bind(undefined);const a:(()=>void)[]=[f];a.filter((fn:()=>void):boolean=>fn===g).forEach((fn:()=>void):void=>fn())}',
  'public static beforeExit():void{const a:(()=>void)[]=[Jobs.ok,Jobs.fail];for(const fn of a){if(fn===Jobs.ok)break;fn()}}',
  'public static distinctFactory():void{const make=():(()=>void)=>Jobs.fail.bind(undefined);const f:()=>void=make();const g:()=>void=make();const a:(()=>void)[]=[f];Option.fromUndefined(a.find((fn:()=>void):boolean=>fn===g)).tapSome((fn:()=>void):void=>{fn()})}',
  'public static savedKey(a:Actor):void{const m:Map<string,Write>=new Map();m.set("x",Object.assign);m.set("x",Other.assign);Option.fromUndefined(m.get("x")).tapSome((put:Write):void=>{put(a,{read:():number=>9})})}',
  'public static remove():number{const a:(()=>void)[]=[Jobs.fail];const removed:(()=>void)[]=a.splice(0,1);for(const fn of a)fn();return removed.length}',
  'public static guard(key:string):void{const m:Map<string,()=>void>=new Map();m.set(key,Jobs.fail);if(key!=="b")Option.fromUndefined(m.get("b")).tapSome((fn:()=>void):void=>{fn()})}',
  'public static last(key:string):void{const m:Map<string,()=>void>=new Map();m.set(key,Jobs.fail);m.set("b",Jobs.ok);Option.fromUndefined(m.get("b")).tapSome((fn:()=>void):void=>{fn()})}',
  'public static earlyKey(key:string):void{const m:Map<string,()=>void>=new Map();m.set(key,Jobs.fail);if(key==="b")return;Option.fromUndefined(m.get("b")).tapSome((fn:()=>void):void=>{fn()})}',
  'public static none():void{const a:number[]=[];const b:(()=>void)[]=a.map(():()=>void=>Jobs.fail);for(const run of b)run()}',
  'public static selectSafe():void{const a:(()=>void)[]=[Jobs.ok,Jobs.fail];const b:(()=>void)[]=a.slice().reverse();Option.fromUndefined(b.at(-1)).tapSome((fn:()=>void):void=>{fn()})}',
  'public static validCopy():number{const a:number[]=[1,2];const b:number[]=Array.from(a);b[1+1]=3;return b.length}',
  'public static prefix():void{const a:(()=>void)[]=[Jobs.ok,Jobs.fail];a.some((fn:()=>void):boolean=>{fn();return true})}',
  'public static suffix():void{const a:(()=>void)[]=[Jobs.fail,Jobs.ok];Option.fromUndefined(a.findLast((fn:()=>void):boolean=>{fn();return true}))}',
  'public static skipped():void{const a:(()=>void)[]=[Jobs.ok,Jobs.fail];a.forEach((fn:()=>void,i:number):void=>{if(i===0)fn()})}',
  'public static aliasSafe():void{const a:(()=>void)[]=[Jobs.fail,Jobs.ok];const b:(()=>void)[]=a.reverse();b[1]=Jobs.ok;for(const fn of a)fn()}',
  'public static sharedLength():number{const a:number[]=[1,2];const b:number[]=a.reverse();a.push(3);b[3]=4;return a.length}',
  'public static unchosen(flag:boolean):void{const a:(()=>void)[]=[Jobs.ok,Jobs.fail];Option.fromUndefined(a.find((fn:()=>void,i:number):boolean=>i===0&&flag)).tapSome((fn:()=>void):void=>{fn()})}',
  'public static renamed(a:Actor):void{const {assign:put}:Copier=Object;put(a,{score:3})}',
  'public static local(a:Actor):void{const put:Write=Other.assign;put(a,{read:():number=>3})}',
  'public static structural(a:Actor):number{const view:Stable=a;return view.read()}',
  'public static callback(flag:boolean):void{const jobs:(()=>void)[]=[Jobs.ok];if(flag)jobs[0]=Jobs.fail;if(!flag)for(const run of jobs)run()}',
  'public static early(flag:boolean):void{const jobs:(()=>void)[]=[Jobs.ok];if(flag){jobs[0]=Jobs.fail;return}for(const run of jobs)run()}',
  'public static recovered(flag:boolean):void{const jobs:(()=>void)[]=[Jobs.ok];if(flag)jobs[0]=Jobs.fail;if(flag)jobs[0]=Jobs.ok;for(const run of jobs)run()}',
  'public static conditional(flag:boolean):void{const jobs:(()=>void)[]=flag?[Jobs.fail]:[Jobs.ok];if(!flag)for(const run of jobs)run()}',
  'public static delayed():void{const jobs:(()=>void)[]=[];jobs.push(Jobs.fail)}',
  'public static changed():void{const jobs:(()=>void)[]=[Jobs.fail].slice();jobs[0]=Jobs.ok;for(const run of jobs)run()}',
  '/** @throws {Failure} */',
  'public static covers():void{const jobs:(()=>void)[]=[Jobs.fail];for(const run of Array.from(jobs))run()}',
  'public static safe(flag:boolean):number{const xs:number[]=[];if(flag)xs.push(2);if(flag)xs[1]=3;return xs.length}',
  'public static valid(flag:boolean):number{const xs:number[]=[1,2];if(flag)xs.pop();if(!flag)xs[2]=3;return xs.length}',
  'public static dense():number{const xs:number[]=[];xs[xs.length]=1;return xs.length}',
  'public static typedValue(n:number):number{const v:number=n;return v}',
  'public static id(row:RecordValue):number{return row.id}',
  'public static full(rows:readonly number[]):number{return rows.length}',
  'public static mode(value:Mode):Mode{return value}',
  'public static map(values:ReadonlyMap<string,number>):boolean{return values.has("a")}',
  'public static single(value:Option<number>):Option<number>{return value.flatMap((n:number):Option<number>=>Option.Some(n))}',
  'public static missingKey(values:ReadonlyMap<string,number>):boolean{return Option.fromUndefined(values.get("a")).isNone()}',
  '/** @fallback Missing map entries use zero. */',
  'public static fallback(m:ReadonlyMap<string,number>):number{return Option.fromUndefined(m.get("a")).getOr(0)}',
  '/** @fallback 缺少测量数据时用 NaN 标记。 */',
  'public static measurement(n:Option<number>):number{return n.getOr(NaN)}',
  'public static capture(flag:boolean):()=>number{let n:number;if(flag)n=1;else n=2;return ():number=>n}',
  'public static caught():void{try{Jobs.fail()}catch(err:unknown){if(err instanceof Failure)return;else{throw err}}}',
  'public static view():null{return null}',
  'public static same(n:number):boolean{return Object.is(n,1)}',
]
const rejectedDeclarations = [
  ['no-type-alias','export §type Identifier=number'],
  ['named-exports','§export { Examples as PublicExamples }'],
  ['nominal-class','export §class Structural {public readonly id:number=1}'],
  ['nominal-class','export §class Sugar {private constructor(private readonly id:number){}}'],
  ['no-nested-option','export interface Nested {readonly value:§Option<Option<number>>}'],
  ['no-redundant-option','export class Always {private constructor(){} §public readonly value:Option<number>=Option.Some(1)}'],
  ['no-redundant-nullable','export class Present {private constructor(){} §public readonly value?:number=1}'],
  ['no-type-assertion','export class Unset {private constructor(){} §public readonly value!:number}'],
]
const document = readFileSync(new URL('../AOT-SUBSET.md',import.meta.url),'utf8')
const refused = [
  ['no-reflection','public static detached(a:Actor):number{const f:()=>number=§a.read;return f()}'],
  ['no-reflection','public static receiver(a:Actor):number{return §a.read.call({})}'],
  ['no-reflection','public static writable(a:Actor):Writable{return §a}'],
  ['no-reflection','public static badAssign(a:Actor):void{const put:Write=Object.assign;§put(a,{read:():number=>2})}'],
  ['no-reflection','public static pickedWriter(a:Actor):void{const ops:Write[]=[Other.assign,Object.assign];const f:Option<Write>=Option.fromUndefined(ops[1]);ops.pop();f.tapSome((put:Write):void=>{§put(a,{read:():number=>7})})}'],
  ['list-subscript','public static restGap():number{const a:number[]=[1,2];const [,...r]:number[]=a;r[§2]=7;return r.length}'],
  ['checked-exceptions','§public static savedFail():void{const a:(()=>void)[]=[Jobs.ok,Jobs.fail];const f:Option<()=>void>=Option.fromUndefined(a[1]);a.pop();f.tapSome((fn:()=>void):void=>{fn()})}'],
  ['checked-exceptions','§public static missingItem():void{const a:(()=>void)[]=[];const [f=Jobs.fail]:(()=>void)[]=a;f()}'],
  ['no-reflection','public static passed(a:Actor):void{§Examples.pass(Object.assign,a)}'],
  ['no-reflection','public static keyedWrite(a:Actor):void{const m:Map<string,Write>=new Map();m.set("x",Object.assign);Option.fromUndefined(m.get("x")).tapSome((put:Write):void=>{§put(a,{read:():number=>9})})}'],
  ['no-reflection','public static listWrite(a:Actor):void{const ops:Write[]=[Object.assign];§ops.forEach((put:Write):void=>{put(a,{read:():number=>9})})}'],
  ['checked-exceptions','§public static entries():void{const m:Map<string,()=>void>=new Map();m.set("a",Jobs.fail);for(const [key,fn] of m){if(key==="a")fn()}}'],
  ['checked-exceptions','§public static updateDuringVisit():void{const a:(()=>void)[]=[Jobs.ok,Jobs.ok];a.forEach((fn:()=>void,i:number):void=>{if(i===0)a[1]=Jobs.fail;fn()})}'],
  ['checked-exceptions','§public static extendDuringLoop():void{const a:(()=>void)[]=[Jobs.ok];for(const fn of a){if(a.length===1)a.push(Jobs.fail);fn()}}'],
  ['checked-exceptions','§public static launch():void{const a:(()=>void)[]=[Jobs.ok];const run=():void=>{Option.fromUndefined(a[0]).tapSome((fn:()=>void):void=>{fn()})};a[0]=Jobs.fail;run()}'],
  ['checked-exceptions','§public static beforeBreak():void{const a:(()=>void)[]=[Jobs.fail,Jobs.ok];for(const fn of a){fn();if(fn===Jobs.fail)break}}'],
  ['checked-exceptions','§public static boundSelection():void{const a:(()=>void)[]=[Jobs.fail];Option.fromUndefined(a[0]).tapSome((fn:()=>void):void=>{fn.bind(undefined)()})}'],
  ['checked-exceptions','§public static sharedFactory():void{const make=():(()=>void)=>Jobs.fail;const f:()=>void=make();const g:()=>void=make();const a:(()=>void)[]=[f];Option.fromUndefined(a.find((fn:()=>void):boolean=>fn===g)).tapSome((fn:()=>void):void=>{fn()})}'],
  ['no-reflection','public static field(a:Actor):void{const ops:Bag={put:Object.assign};§ops.put(a,{read:():number=>9})}'],
  ['no-reflection','public static changedOp(a:Actor):void{let put:Write=Other.assign;put=Object.assign;§put(a,{read:():number=>9})}'],
  ['checked-exceptions','§public static filtered():void{const a:(()=>void)[]=[Jobs.fail];for(const fn of a.filter((f:()=>void):boolean=>f===Jobs.fail))fn()}'],
  ['checked-exceptions','§public static mapped():void{const a:(()=>void)[]=[Jobs.fail];for(const fn of a.map((f:()=>void):()=>void=>f))fn()}'],
  ['checked-exceptions','§public static joined():void{const a:(()=>void)[]=[Jobs.ok];for(const fn of a.concat([Jobs.fail]))fn()}'],
  ['checked-exceptions','§public static popped():void{const a:(()=>void)[]=[Jobs.fail];Option.fromUndefined(a.pop()).tapSome((fn:()=>void):void=>{fn()})}'],
  ['checked-exceptions','§public static shifted():void{const a:(()=>void)[]=[Jobs.fail];Option.fromUndefined(a.shift()).tapSome((fn:()=>void):void=>{fn()})}'],
  ['checked-exceptions','§public static spliced():void{const a:(()=>void)[]=[Jobs.fail];for(const fn of a.splice(0,1))fn()}'],
  ['list-subscript','public static computedIndex():number{const a:number[]=[];a[§1+1]=4;return a.length}'],
  ['list-subscript','public static sliceHole():number{const a:number[]=[1];const b:number[]=a.slice();b[§3]=4;return b.length}'],
  ['list-subscript','public static conditionalHole(flag:boolean):number{const xs:number[]=[1,2];if(flag)xs.push(3);const ys:number[]=xs.slice(-2,1);ys[§1]=4;return ys.length}'],
  ['checked-exceptions','§public static conditionalTail(flag:boolean):void{const xs:(()=>void)[]=[Jobs.ok,Jobs.fail];if(flag)xs.push(Jobs.ok);Option.fromUndefined(xs.slice(-1)[0]).tapSome((fn:()=>void):void=>{fn()})}'],
  ['checked-exceptions','/** @fallback An empty list has no callback, so use the failing default. */\n§public static emptyHandler(flag:boolean):void{const xs:(()=>void)[]=[Jobs.ok];if(flag)xs.pop();Option.fromUndefined(xs.at(-1)).getOr(Jobs.fail)()}'],
  ['list-subscript','public static fromHole():number{const a:number[]=[1];const b:number[]=Array.from(a);b[§3]=4;return b.length}'],
  ['checked-exceptions','§public static generated():void{const a:number[]=[1];const b:(()=>void)[]=a.map(():()=>void=>Jobs.fail);for(const run of b)run()}'],
  ['checked-exceptions','§public static selectFail():void{const a:(()=>void)[]=[Jobs.fail,Jobs.ok];const b:(()=>void)[]=a.slice().reverse();Option.fromUndefined(b.at(-1)).tapSome((fn:()=>void):void=>{fn()})}'],
  ['no-reflection','public static indirect(a:Actor):void{const edit=(f:Write):void=>{f.apply(Object,[a,{read:():number=>9}])};§edit(Object.assign)}'],
  ['checked-exceptions','§public static stopped():void{const a:(()=>void)[]=[Jobs.fail,Jobs.ok];a.some((fn:()=>void):boolean=>{fn();return true})}'],
  ['checked-exceptions','§public static lastFound():void{const a:(()=>void)[]=[Jobs.ok,Jobs.fail];Option.fromUndefined(a.findLast((run:()=>void,i:number):boolean=>i===1)).tapSome((fn:()=>void):void=>{fn()})}'],
  ['checked-exceptions','§public static aliasCall():void{const a:(()=>void)[]=[Jobs.ok,Jobs.ok];const b:(()=>void)[]=a.fill(Jobs.ok);b[0]=Jobs.fail;for(const fn of a)fn()}'],
  ['list-subscript','public static sharedHole():number{const a:number[]=[1,2];const b:number[]=a.reverse();a.pop();b[§2]=4;return a.length}'],
  ['no-reflection','public static badDestructure(a:Actor):void{const {assign:put}:Copier=Object;§put(a,{read:():number=>2})}'],
  ['no-reflection','public static mutable(a:Actor):void{const {assign:put}:MutableCopier=§Object;put(a,{score:3})}'],
  ['no-reflection','public static grow(a:Actor):void{§Object.assign(a,{extra:3})}'],
  ['checked-exceptions','§public static uncaught():void{Jobs.fail()}'],
  ['checked-exceptions','§public static copied():void{const jobs:(()=>void)[]=[Jobs.fail];for(const run of Array.from(jobs))run()}'],
  ['checked-exceptions','§public static closure():void{const jobs:(()=>void)[]=[Jobs.ok];const edit=():void=>{jobs[0]=Jobs.fail};edit();for(const run of jobs)run()}'],
  ['checked-exceptions','§public static repeated():void{const jobs:(()=>void)[]=[];for(let i:number=0;i<2;i+=1)jobs.push(Jobs.fail);for(const run of jobs)run()}'],
  ['list-subscript','public static hole(flag:boolean):number{const xs:number[]=flag?[]:[1];xs[§1]=2;return xs.length}'],
  ['list-subscript','public static length():number{const xs:number[]=[1];xs.length=§xs.length*2;return xs.length}'],
  ['no-type-assertion','public static cast(n:number):number{return §n as number}'],
  ['no-type-assertion','public static asserted(flag:boolean):number{let §v!:number;if(flag)v=1;return v}'],
  ['declarations','public static mutableList(xs:§number[]):number{return xs.length}'],
  ['named-errors','public static error():never{throw §new Error("failure")}'],
  ['no-inline-object','public static inline(row:§{id:number}):number{return row.id}'],
  ['typed-dictionary','public static dictionary(m:§ReadonlyMap<string,object>):number{return m.size}'],
  ['read-convergence','public static loose(xs:readonly number[]):boolean{return §xs[0]===1}'],
  ['no-any','public static anyInput(v:§any):string{return String(v)}'],
  ['no-computed-type','public static computed<T>(v:§T extends number?number:string):string{return String(v)}'],
  ['no-union','public static union(v:§number|string):string{return String(v)}'],
  ['no-internal-unknown','public static opaque(v:§unknown):string{return String(v)}'],
  ['catch-dispatch','public static untyped():void{try{Jobs.ok()}§catch(err){if(err instanceof Failure)return;else{throw err}}}'],
  ['require-fallback-reason','public static missing(n:Option<number>):number{return n.toUndefined() §?? 0}'],
  ['require-fallback-reason','public static sentinel(n:Option<number>):number{return §n.getOr(NaN)}'],
  ['no-mutable-arrow-capture','public static mutableCapture():()=>number{let n:number=0;const read=():number=>§n;n+=1;return read}'],
  ['no-redundant-arrow-type','public static duplicate():void{const run:§()=>void=():void=>Jobs.ok();run()}'],
  ['no-redundant-option-check','public static duplicateGuard(n:Option<number>):boolean{if(n.isNone())return false;return §n.isSome()}'],
  ['no-redundant-null-check','public static missingId(id:number):boolean{return §typeof id==="undefined"}'],
  ['no-redundant-throws','/** @throws {§Failure} */\npublic static redundant():void{Jobs.ok()}'],
  ['boolean-operands','public static truthy(n:number):boolean{return §n?true:false}'],
  ['closed-world','public static host():number{return §Date.now()}'],
]
test('every static-oop rule has an explicit negative fixture',()=>{
  const registered = new Set(Object.keys(plugin.rules))
  assert.deepEqual(new Set([...refused,...rejectedDeclarations].map(([rule])=>rule)),registered)
  const rules = [...document.matchAll(/^(?:\| |### )`([a-z-]+)`(?= \||\r?$)/gm)].map(m=>m[1])
  assert.deepEqual(rules.sort(),[...registered].sort())
})

for (const extension of ['ts','tsx']) test('complete preset accepts exactly the reference cases in .'+extension,()=>{
  const file=resolve('test/subset.'+extension)
  const lines=[...shared,...allowed]
  const expected=[]
  const dispatched=[]
  function reject([rule,marked]){
    let line=0
    let column=0
    let markedLine=0
    for(const part of marked.split('\n')){
      line=lines.push(part.replace('§',''))
      if(part.includes('§')){
        column=part.indexOf('§')+1
        markedLine=line
      }
    }
    assert.ok(column>0)
    expected.push(['static-oop/'+rule,markedLine,column,2])
    if(rule==='no-reflection')dispatched.push([markedLine,column])
  }
  if(extension==='tsx') lines.push('public static page():object{return <Examples.view/>}')
  else reject(['no-type-assertion','public static cast2(n:number):number{return §<number>n}'])
  for(const entry of refused) reject(entry)
  const fallback=lines.findIndex(line=>line.includes('n.toUndefined()'))
  const reason=expected.findIndex(item=>item[0]==='static-oop/require-fallback-reason'&&item[1]===fallback+1)
  expected.splice(reason,0,['static-oop/read-convergence',fallback+1,lines[fallback].indexOf('n.toUndefined()')+1,2])
  lines.push('}')
  for(const entry of rejectedDeclarations) reject(entry)
  const snippets = [...document.matchAll(/```ts\r?\n([\s\S]*?)\r?\n```/g)]
  assert.ok(snippets.length)
  const included = lines.length
  for(const [,snippet] of snippets) {
    for(const row of snippet.split(/\r?\n/)) {
      const line=lines.push(row)
      if(row.includes('// 拒绝')) {
        const column=row.search(/\S/)+1
        expected.push([StaticDispatch.rule,line,column,2])
        dispatched.push([line,column])
      }
    }
  }
  const text=lines.join('\n')
  const options={module:ts.ModuleKind.NodeNext,target:ts.ScriptTarget.ES2023,lib:['lib.es2024.d.ts'],strict:true,types:[],noEmit:true,
    jsx:ts.JsxEmit.Preserve, noUncheckedIndexedAccess:true,exactOptionalPropertyTypes:true}
  const host=ts.createCompilerHost(options)
  const load=host.getSourceFile
  const source=ts.createSourceFile(file,text,options.target,true)
  const jsx=resolve('test/element.d.ts')
  const element=ts.createSourceFile(jsx,'declare namespace JSX { interface Element { readonly kind:string } }',options.target,true)
  host.getSourceFile=(path,...args)=>resolve(path)===file?source:resolve(path)===jsx?element:load(path,...args)
  const program=ts.createProgram(extension==='tsx'?[file,jsx]:[file],options,host)
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d=>d.messageText),[])
  const linter=new Linter()
  const result=linter.verify(text,staticOop({rules:'all',parserOptions:{programs:[program]}}),file)
  const allowedEnd=shared.length+allowed.length
  const closedLine=expected.find(item=>item[0]==='static-oop/closed-world')[1]
  const booleanAt=expected.findIndex(item=>item[0]==='static-oop/boolean-operands')
  expected.splice(booleanAt+1,0,['@typescript-eslint/strict-boolean-expressions',expected[booleanAt][1],expected[booleanAt][2],2])
  const actual=result.map(m=>[m.ruleId,m.line,m.column,m.severity])
    .filter(([id,line])=>id!=='static-oop/closed-world'||line<=allowedEnd||line===closedLine)
  assert.deepEqual(actual,expected)
  const hits=[]
  const checker=program.getTypeChecker()
  function walk(node){
    if(StaticDispatch.violates(node,()=>checker)){
      const {line,character}=source.getLineAndCharacterOfPosition(node.getStart())
      hits.push([line+1,character+1])
    }
    ts.forEachChild(node,walk)
  }
  walk(source)
  assert.deepEqual(hits,dispatched)
  assert.ok(expected.some(([,line])=>line>included))
  console.log(extension,expected.length,'expected diagnostics matched, no extras')
})
