import {test} from 'node:test'
import {verify, generated, observe} from './aot-cases.mjs'

test('generated callback histories agree with executed callbacks', () => {
  const cases = []
  const histories = [
    ['append','a.push(fail)'],['prepend','a.unshift(fail)'],['remove','a.push(fail);a.shift();a.shift()'],
    ['replace','a.splice(0,1,fail)'],['deleteFirst','a.unshift(fail);a.shift()'],
    ['drop','a.push(fail);a.splice(-1,1)'],['branch','if(flag)a[0]=fail'],
    ['safeBranch','if(flag)a.push(fail);else a.push(ok);a.pop()'],
    ['change','a[0]=fail;a[0]=ok'],['conditional','a[0]=flag?fail:ok'],
  ]
  const consumers = [['loop','for(const fn of a)fn()'],['each','a.forEach(fn=>fn())'],['copy','a.slice().map(fn=>fn())'],['save','void a']]
  for(const [name,changes] of histories)
    for(const [mode,use] of consumers) {
      const body = 'const a=[ok];'+changes+';'+use
      cases.push(generated(name+mode,body,body.replace('const a=', 'const a:(()=>void)[]=')))
    }
  for(const [name,body] of [
    ['mapKey','const m=new Map();m.set(key,fail);m.get(key)?.()'],
    ['mapOther','const m=new Map();m.set("one",fail);m.get("two")?.()'],
    ['mapValues','const m=new Map();m.set(key,fail);for(const fn of m.values())fn()'],
    ['mapClear','const m=new Map();m.set(key,fail);m.clear();for(const fn of m.values())fn()'],
    ['mapReplace','const m=new Map();m.set(key,fail);m.set(key,ok);m.get(key)?.()'],
    ['setLoop','const m=new Set();m.add(fail);for(const fn of m)fn()'],
    ['setDelete','const m=new Set();m.add(fail);m.delete(fail);for(const fn of m)fn()'],
    ['setEach','const m=new Set();m.add(fail);m.forEach(fn=>fn())'],
    ['mapEach','const m=new Map();m.set(key,fail);m.forEach(fn=>fn())'],
  ])cases.push(generated(name,body,body.replace('new Map()', 'new Map<string,()=>void>()').replace('new Set()', 'new Set<()=>void>()')))
  verify(cases.map(([name,method,expected])=>[name,method.replace('fail:()=>void,ok:()=>void,','').replaceAll(/\b(fail|ok)\b/g,'Work.$1'),expected]),
    'static-oop/checked-exceptions',[
      "import { CheckedException } from 'static-oop-for-aot'",
      'class Failure extends CheckedException {private readonly id=1}',
      'class Work {',
      'private constructor(){}',
      '/** @throws {Failure} */',
      'public static fail():void{throw new Failure()}',
      'public static ok():void{}',
      '}',
    ])
})

test('observable callback effects across scopes, copies and feasible paths', () => {
  const cases=[]
  const ops = [
    ['closure','const edit=()=>{a[0]=fail};edit()'],
    ['deferred','const edit=()=>{a[0]=fail};void edit'],
    ['parameter','function edit(x){x[0]=fail} edit(a)'],
    ['repeat','for(let i=0;i<2;i++)a.push(fail)'],
    ['zero','for(let i=0;i<0;i++)a.push(fail)'],
    ['early','if(flag){a[0]=fail;return}'],
    ['opposite','if(flag)a[0]=fail;if(flag)return'],
    ['branch','if(flag)a[0]=fail'],
    ['repeated','if(flag)a[0]=fail;if(flag)a[0]=ok'],
    ['arrayCopy','const c=Array.from([fail]);a.push(...c)'],
    ['replace','const c=[fail].slice();c[0]=ok;a.push(...c)'],
  ]
  for(const [name,edit] of ops)for(const [mode,call] of [
    ['always','for(const fn of a)fn()'],['no','if(!flag)for(const fn of a)fn()'],
    ['yes','if(flag)for(const fn of a)fn()']
  ]) {
    const body='const a=[ok];'+edit+';'+call
    cases.push(generated(name+mode,body,body.replace('const a=', 'const a:(()=>void)[]=').replace('edit(x)','edit(x:(()=>void)[])')))
  }
  for(const [name,body] of [
    ['cloneMap','const m=new Map();m.set(key,fail);const c=new Map(m);m.clear();c.get(key)?.()'],
    ['cloneSet','const m=new Set();m.add(fail);const c=new Set(m);m.clear();for(const fn of c)fn()'],
    ['resetMap','const m=new Map();m.set(key,fail);const c=new Map(m);c.set(key,ok);c.get(key)?.()'],
    ['mapParam','const m=new Map();function edit(x){x.set(key,fail)}edit(m);m.get(key)?.()'],
    ['from','const a=[fail];for(const fn of Array.from(a))fn()'],
    ['factory','function make(){return [fail]} for(const fn of make())fn()'],
    ['factoryParam','function make(x){return [x]}for(const fn of make(fail))fn()'],
    ['sliceCleared','const c=[fail].slice();c[0]=ok;for(const fn of c)fn()'],
    ['snapshot','const a=[fail];const c=a.slice();a[0]=ok;for(const fn of c)fn()'],
    ['conditional','const a=flag?[fail]:[ok];if(!flag)for(const fn of a)fn()'],
    ['conditionalThrows','const a=flag?[fail]:[ok];if(flag)for(const fn of a)fn()'],
  ]) cases.push(generated(name,body,body.replace('new Map()', 'new Map<string,()=>void>()')
    .replace('new Set()', 'new Set<()=>void>()').replace('edit(x)','edit(x:Map<string,()=>void>)')
    .replace('make(x)','make(x:()=>void)')))
  verify(cases.map(([name,method,expected])=>[name,method.replace('fail:()=>void,ok:()=>void,','').replaceAll(/\b(fail|ok)\b/g,'Work.$1'),expected]),
    'static-oop/checked-exceptions',[
      "import {CheckedException} from 'static-oop-for-aot'",
      'class Failure extends CheckedException {private readonly id=1}',
      'class Work {',
      'private constructor(){}',
      '/** @throws {Failure} */',
      'public static fail():void{throw new Failure()}',
      'public static ok():void{}',
      '}',
    ])
})

test('array return values and the mutated source agree with execution',()=>{
  const cases=[]
  for(const [i,initial] of ['[fail,ok]','[ok,fail]','[ok,ok]','[fail,fail]'].entries()){
    for(const [name,action] of [
      ['pop','a.pop()?.()'],['shift','a.shift()?.()'],
      ['first','for(const fn of a.splice(0,1))fn()'],
      ['last','for(const fn of a.splice(-1,1))fn()'],
      ['remaining','const removed=a.splice(0,1);for(const fn of a)fn();void removed'],
      ['stored','const removed=a.pop();void removed'],
      ['earlier','const fn=a.shift();a[0]=ok;fn?.()'],
      ['map','for(const fn of a.map(x=>x))fn()'],
      ['replace','for(const fn of a.map(x=>ok))fn()'],
      ['make','for(const fn of a.map(x=>fail))fn()'],
      ['filter','for(const fn of a.filter(x=>x===fail))fn()'],
      ['exclude','for(const fn of a.filter(x=>x!==fail))fn()'],
      ['concat','for(const fn of [ok].concat(a))fn()'],
      ['append','for(const fn of a.concat([fail]))fn()'],
    ]) {
      const body='const a='+initial+';'+action
      cases.push(generated(name+i,body,body.replace('const a=', 'const a:(()=>void)[]=')))
    }
  }
  verify(cases.map(([name,method,expected])=>[name,method.replace('fail:()=>void,ok:()=>void,','').replaceAll(/\b(fail|ok)\b/g,'Work.$1'),expected]),
    'static-oop/checked-exceptions',[
      "import {CheckedException} from 'static-oop-for-aot'",
      'class Failure extends CheckedException {private readonly id=1}',
      'class Work {',
      'private constructor(){}',
      '/** @throws {Failure} */',
      'public static fail():void{throw new Failure()}',
      'public static ok():void{}',
      '}',
    ])
})

test('map equality, guards, overwrite and delete select the reachable entries',()=>{
  const cases=[]
  for(const [i,history] of [
    'm.set(key,fail)', 'm.set(key,fail);m.set("b",ok)','m.set("b",ok);m.set(key,fail)',
    'm.set(key,fail);m.delete("b")','m.set("b",fail);m.set(key,ok)','m.set("b",fail);m.delete(key)',
  ].entries()) for(const [j,guard] of ['','if(key==="b")','if(key!=="b")'].entries()){
    const body='const m=new Map();'+history+';'+guard+'m.get("b")?.()'
    const outcomes=['a','b'].map(key=>observe(body,false,key))
    cases.push(['entry'+i+'_'+j,'(key:string):void{'+body.replace('new Map()', 'new Map<string,()=>void>()').replaceAll(/\b(fail|ok)\b/g,'Work.$1')+'}',outcomes.some(Boolean)])
  }
  verify(cases,'static-oop/checked-exceptions',[
    "import {CheckedException} from 'static-oop-for-aot'",
    'class Failure extends CheckedException {private readonly id=1}',
    'class Work {',
    'private constructor(){}',
    '/** @throws {Failure} */',
    'public static fail():void{throw new Failure()}',
    'public static ok():void{}',
    '}',
  ])
})

test('callback sequence edits propagate independently to result and remaining array',()=>{
  const cases=[]
  for(const [i,edit] of ['a.pop()','a.shift()','a.splice(-2,1)','a.splice(0,2,ok)'].entries())
    for(const [j,input] of ['[fail,ok,ok]','[ok,fail,ok]','[ok,ok,fail]','[ok,ok,ok]'].entries())
      for(const [k,consumer] of ['a','a.slice()','Array.from(a)','a.map(x=>x)','a.filter(x=>x!==fail)','a.concat([ok])'].entries())
        for(const [n,binding] of ['const removed=',''].entries()){
          const body='const a='+input+';'+binding+edit+';for(const fn of '+consumer+')fn()'
          const typed=body.replace('const a=','const a:(()=>void)[]=').replaceAll(/\b(fail|ok)\b/g,'Work.$1')
          cases.push(generated('edits_'+i+j+k+n,body,typed))
        }
  verify(cases,'static-oop/checked-exceptions',[
    "import {CheckedException} from 'static-oop-for-aot'",
    'class Failure extends CheckedException {private readonly id=1}',
    'class Work {',
    'private constructor(){}',
    '/** @throws {Failure} */',
    'public static fail():void{throw new Failure()}',
    'public static ok():void{}',
    '}',
  ])
})

test('guard and overwrite order agree for both literal and variable lookup keys',()=>{
  const cases=[]
  const histories=['m.set(key,fail)','m.set("b",fail)','m.set(key,fail);m.set("b",ok)',
    'm.set("b",fail);m.set(key,ok)','m.set("b",fail);m.delete(key)','m.set(key,fail);m.delete("b")',
    'm.set(key,fail);if(flag)m.set("b",ok)','m.set("b",fail);m.clear()']
  for(const [i,history] of histories.entries())for(const [j,lookup] of ['key','"b"'].entries())
    for(const [k,branch] of ['','if(key==="b")','if(key!=="b")','if(key==="b")return;','if(key!=="b")return;'].entries()){
      const body='const m=new Map();'+history+';'+branch+'m.get('+lookup+')?.()'
      const outcomes=['a','b'].flatMap(key=>[true,false].map(flag=>observe(body,flag,key)))
      const typed=body.replace('new Map()', 'new Map<string,()=>void>()').replaceAll(/\b(fail|ok)\b/g,'Work.$1')
      cases.push(['key_'+i+j+k,'(key:string,flag:boolean):void{'+typed+'}',outcomes.some(Boolean)])
    }
  verify(cases,'static-oop/checked-exceptions',[
    "import {CheckedException} from 'static-oop-for-aot'",
    'class Failure extends CheckedException {private readonly id=1}',
    'class Work {',
    'private constructor(){}',
    '/** @throws {Failure} */',
    'public static fail():void{throw new Failure()}',
    'public static ok():void{}',
    '}',
  ])
})

test('returned collections preserve selection order across chained operations',()=>{
  const cases=[]
  for(const [i,seed] of ['[fail,ok]','[ok,fail]','[ok,ok]','[fail,fail]'].entries())
    for(const [j,transform] of [
      'a.slice().map(x=>x)','a.filter(x=>x===ok).concat([fail])','a.concat([ok]).slice(1)',
      'a.map(x=>x===fail?ok:fail)','a.filter(x=>x===fail).slice(-1)','Array.from(a,x=>ok)',
      'Array.from(a,x=>fail)','a.slice().reverse()','a.splice(0,1).concat(a)',
      'a.map(x=>x).filter(x=>x!==ok)','a.filter((x,i)=>i===0)','a.map((x,i)=>i===1?ok:x)',
    ].entries())
      for(const [k,take] of ['b[0]?.()','b[1]?.()','b.at(-1)?.()','for(const fn of b)fn()'].entries()){
        const body='const a='+seed+';const b='+transform+';'+take
        const typed=body.replace('const a=', 'const a:(()=>void)[]=').replaceAll(/\b(fail|ok)\b/g,'Work.$1')
        cases.push(generated('chain_'+i+'_'+j+'_'+k,body,typed))
      }
  verify(cases,'static-oop/checked-exceptions',[
    "import {CheckedException} from 'static-oop-for-aot'",
    'class Failure extends CheckedException {private readonly id=1}',
    'class Work {',
    'private constructor(){}',
    '/** @throws {Failure} */',
    'public static fail():void{throw new Failure()}',
    'public static ok():void{}',
    '}',
  ])
})

test('callback factories over data arrays run only for existing elements',()=>{
  const cases=[]
  for(const [n,seed] of ['[]','[11]','[11,22]'].entries())
    for(const [j,expr] of ['a.map(()=>fail)','a.map(()=>ok)','Array.from(a,()=>fail)',
      'a.map((x,i)=>i===1?fail:ok)','a.map(x=>x===22?fail:ok)',
      'a.map(x=>x===11?ok:fail)','Array.from(a,(x,i)=>i===0?ok:fail)'].entries())
      for(const [k,read] of ['void b','b[0]?.()','b.at(-1)?.()','for(const fn of b)fn()'].entries()){
        const body='const a='+seed+';const b='+expr+';'+read
        const typed=body.replace('const a=', 'const a:number[]=').replaceAll(/\b(fail|ok)\b/g,'Work.$1')
        cases.push(generated('produce_'+n+'_'+j+'_'+k,body,typed))
      }
  verify(cases,'static-oop/checked-exceptions',[
    "import {CheckedException} from 'static-oop-for-aot'",
    'class Failure extends CheckedException {private readonly id=1}',
    'class Work {',
    'private constructor(){}',
    '/** @throws {Failure} */',
    'public static fail():void{throw new Failure()}',
    'public static ok():void{}',
    '}',
  ])
})

test('short circuit iteration executes only a reachable prefix or suffix',()=>{
  const cases=[]
  for(const [i,seed] of ['[]','[ok,fail]','[fail,ok]','[ok,ok]','[fail,fail]'].entries())
    for(const method of ['some','every','find','findIndex','findLast','findLastIndex'])
      for(const [j,stop] of ['true','false','i===0','i===1','flag','fn===ok'].entries()){
        const body='const a='+seed+';a.'+method+'((fn,i)=>{fn();return '+stop+'})'
        const typed=body.replace('const a=', 'const a:(()=>void)[]=').replaceAll(/\b(fail|ok)\b/g,'Work.$1')
        cases.push(generated('prefix_'+i+'_'+method+'_'+j,body,typed))
      }
  verify(cases,'static-oop/checked-exceptions',[
    "import {CheckedException} from 'static-oop-for-aot'",
    'class Failure extends CheckedException {private readonly id=1}',
    'class Work {',
    'private constructor(){}',
    '/** @throws {Failure} */',
    'public static fail():void{throw new Failure()}',
    'public static ok():void{}',
    '}',
  ])
})

test('collection aliases and conditional updates agree with executed contents',()=>{
  const cases=[]
  const edits=[
    'const b=a.reverse();b[0]=ok',
    'const b=a.reverse();a[0]=ok',
    'const b=a.fill(ok);b[0]=fail',
    'const b=a.copyWithin(0,1);b[1]=fail',
    'const b=a.slice();b[0]=fail',
    'const b=a.slice();a[0]=fail',
    'const b=flag?a:a.slice();b[0]=fail',
    'const b=a;flag&&b.push(fail)',
    'const b=a;flag?b.push(fail):b.push(ok)',
    'const b=a;b.length=0',
  ]
  for(const [i,seed] of ['[ok,ok]','[ok,fail]','[fail,ok]'].entries())
    for(const [j,edit] of edits.entries())
      for(const receiver of ['a','b'])for(const [k,use] of ['[0]?.()','[1]?.()','.forEach(fn=>fn())'].entries()){
        const body='const a='+seed+';'+edit+';'+receiver+use
        const typed=body.replace('const a=', 'const a:(()=>void)[]=').replaceAll(/\b(fail|ok)\b/g,'Work.$1')
        cases.push(generated('alias_'+i+'_'+j+'_'+receiver+k,body,typed))
      }
  verify(cases,'static-oop/checked-exceptions',[
    "import {CheckedException} from 'static-oop-for-aot'",
    'class Failure extends CheckedException {private readonly id=1}',
    'class Work {',
    'private constructor(){}',
    '/** @throws {Failure} */',
    'public static fail():void{throw new Failure()}',
    'public static ok():void{}',
    '}',
  ])
})

test('selection predicates and guarded iteration agree with the selected function',()=>{
  const cases=[]
  for(const [i,seed] of ['[]','[ok,fail]','[fail,ok]','[ok,ok]','[fail,fail]'].entries())
    for(const method of ['find','findLast'])for(const [j,test] of [
      'true','false','i===0','i===1','fn===fail','fn!==fail','flag','i>0','i<1','i===0&&flag','i===1||flag',
    ].entries())for(const [k,use] of ['void selected','selected?.()'].entries()){
      const body='const a='+seed+';const selected=a.'+method+'((fn,i)=>'+test+');'+use
      const typed=body.replace('const a=', 'const a:(()=>void)[]=').replaceAll(/\b(fail|ok)\b/g,'Work.$1')
      cases.push(generated('select_'+i+'_'+method+'_'+j+'_'+k,body,typed))
    }
  for(const [i,seed] of ['[]','[ok,fail]','[fail,ok]','[ok,ok]','[fail,fail]'].entries())
    for(const method of ['some','every','forEach','findLast'])for(const [j,test] of [
      'fn===ok','fn!==fail','i===0','i===1','i>0','i<1','false','true'
    ].entries()){
      const body='const a='+seed+';a.'+method+'((fn,i)=>{if('+test+')fn();return i===1})'
      const typed=body.replace('const a=', 'const a:(()=>void)[]=').replaceAll(/\b(fail|ok)\b/g,'Work.$1')
      cases.push(generated('guard_'+i+'_'+method+'_'+j,body,typed))
    }
  verify(cases,'static-oop/checked-exceptions',[
    "import {CheckedException} from 'static-oop-for-aot'",
    'class Failure extends CheckedException {private readonly id=1}',
    'class Work {',
    'private constructor(){}',
    '/** @throws {Failure} */',
    'public static fail():void{throw new Failure()}',
    'public static ok():void{}',
    '}',
  ])
})

test('seeded callback histories agree with execution after multiple edits', () => {
  const cases = []
  let seed = 20261229
  const pick = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed / 4294967296 * n)
  }
  const steps = ['a.push(fail)','a.push(ok)','a.reverse()','a.shift()','a.pop()',
    'a.unshift(fail)','a.unshift(ok)','a.splice(-2,1,fail)','a.splice(0,1)',
    'a.fill(ok,0,2)','a.fill(fail,-1)','a.length=0','a[0]=ok','a[0]=fail',
    'a[a.length]=fail','a.copyWithin(0,1)','a.copyWithin(1,0,1)']
  for(let i=0;i<640;i++){
    const changes = Array.from({length:3+pick(6)},()=>steps[pick(steps.length)]).join(';')
    const use = ['a[0]?.()','a[1]?.()','for(const fn of a)fn()','a.slice(1).forEach(fn=>fn())'][pick(4)]
    const body='const a=[ok,fail];'+changes+';'+use
    const typed=body.replace('const a=', 'const a:(()=>void)[]=').replaceAll(/\b(fail|ok)\b/g,'Work.$1')
    cases.push(generated('sequence'+i,body,typed))
  }
  verify(cases,'static-oop/checked-exceptions',[
    "import {CheckedException} from 'static-oop-for-aot'",
    'class Failure extends CheckedException {private readonly id=1}',
    'class Work {',
    'private constructor(){}',
    '/** @throws {Failure} */',
    'public static fail():void{throw new Failure()}',
    'public static ok():void{}',
    '}',
  ])
})

test('branch-sensitive callback and length changes preserve subsequent positions', () => {
  const cases = []
  const branches = ['if(flag)a.pop()', 'if(flag)a.unshift(ok)', 'if(flag)a.shift()',
    'if(flag)a.splice(0,1);else a.push(fail)', 'if(flag)a.reverse()', 'if(flag)a.length=0']
  const after = ['a.reverse()', 'a.push(fail)', 'a.fill(ok,0,1)', 'a.splice(-1,1)', 'a.pop()']
  for (const [i,first] of branches.entries()) for (const [j,last] of after.entries())
    for (const slot of [0,1,2]) {
      const body='const a=[ok,fail];'+first+';'+last+';a['+slot+']?.()'
      cases.push(generated('branch_'+i+'_'+j+'_'+slot,body,
        body.replace('const a=', 'const a:(()=>void)[]=').replaceAll(/\b(fail|ok)\b/g,'Work.$1')))
    }
  verify(cases,'static-oop/checked-exceptions',[
    "import {CheckedException} from 'static-oop-for-aot'",
    'class Failure extends CheckedException {private readonly id=1}',
    'class Work {',
    'private constructor(){}',
    '/** @throws {Failure} */',
    'public static fail():void{throw new Failure()}',
    'public static ok():void{}',
    '}',
  ])
})
