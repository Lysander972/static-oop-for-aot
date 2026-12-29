import {test} from 'node:test'
import {verify, generated, observe, temporal, temporalTypes} from './aot-cases.mjs'

test('temporal capture and bound callbacks use the actual reference at invocation',()=>{
  const cases=[]
  for(const initial of ['fail','ok']) for(const changed of ['fail','ok'])
    for(const [kind,start,lookup,write] of [
      ['array','const a=['+initial+']','a[0]','a[0]='+changed],
      ['map','const m=new Map();m.set(key,'+initial+')','m.get(key)','m.set(key,'+changed+')'],
    ])for(const [mode,read] of [['closure','()=>'+lookup+'?.()'],['value',lookup]])
      for(const [when,invoke] of [['before','run?.();'+write],['after',write+';run?.()'],['both','run?.();'+write+';run?.()']])
        temporal(cases,kind+initial+changed+mode+when,start+';const run='+read+';'+invoke)
  for(const [kind,result] of [['same','f'],['fresh','fail.bind(undefined)'],['other','ok.bind(undefined)']])
    for(const op of ['===','!==']) for(const [i,query] of ['filter','find'].entries()){
      const body='const f=fail.bind(undefined);const g='+result+';const a=[f];a.'+query+'(x=>x'+op+'g)'+(i?'?.()':'.forEach(x=>x())')
      temporal(cases,kind+i+(op==='==='?'eq':'ne'),body)
    }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('mutation while visiting callbacks observes the correct element and length',()=>{
  const cases=[]
  for (const [n,initial] of ['[ok,fail]','[ok,ok]','[fail,ok]'].entries())
    for(const [j,edit] of ['a.pop()','a[1]=fail','a[1]=ok','a.push(fail)','a.shift()','a.splice(1,1,fail)','a.length=0'].entries())
      for(const method of ['forEach','some','every','map','forOf']){
        const loop=method==='forOf'?'let i=0;for(const fn of a){if(i===0)'+edit+';fn();i++}':
          'a.'+method+'((fn,i)=>{if(i===0)'+edit+';fn();return '+(method==='every')+'})'
        temporal(cases,'visit'+n+'_'+j+method,'const a='+initial+';'+loop)
      }
  temporal(cases,'appended','const a=[ok];for(const fn of a){if(a.length===1)a.push(fail);fn()}')
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('iteration keeps map entry keys paired with their callback values',()=>{
  const cases=[]
  for (const [i,source] of ['m','m.entries()'].entries())
    for(const [j,condition] of ['true','k==="a"','k!=="a"','k==="b"','k==="c"'].entries())
      for(const [n,values] of [['first','fail,ok'],['second','ok,fail'],['neither','ok,ok']]){
        const [a,b]=values.split(',')
        temporal(cases,'entries'+i+j+n,'const m=new Map();m.set("a",'+a+');m.set("b",'+b+');for(const [k,fn] of '+source+'){if('+condition+')fn()}')
      }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('later reads observe mutations after visiting and closures at successive call sites',()=>{
  const cases=[]
  for (const [n,seed] of ['[ok,fail]','[ok,ok]','[fail,ok]'].entries())
    for (const [j,edit] of ['a.pop()','a[1]=fail','a[1]=ok','a.push(fail)','a.shift()','a.splice(1,1,fail)','a.length=0'].entries())
      for (const [k,iteration] of ['a.forEach((fn,i)=>{if(i===0)EDIT})','let i=0;for(const fn of a){if(i===0)EDIT;i++}'].entries())
        for (const [h,read] of ['for(const fn of a)fn()','a[0]?.()','a[1]?.()'].entries())
          temporal(cases,'post'+n+j+k+h,'const a='+seed+';'+iteration.replace('EDIT',edit)+';'+read)
  for (const start of ['ok','fail'])for(const end of ['ok','fail'])
    for(const [i,callee] of ['run()','const next=run;next()','const outer=()=>run();outer()','[1].forEach(()=>run())'].entries())
      temporal(cases,'chain'+start+end+i,'const a=['+start+'];const run=()=>a[0]?.();a[0]='+end+';'+callee)
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('map callbacks see only the key currently visited',()=>{
  const cases=[]
  for(const [i,action] of [
    'm.forEach((fn,k)=>{if(k==="a")fn()})','m.forEach((fn,k)=>{if(k!=="a")fn()})',
    'for(const [k,fn] of m){if(k!=="a")continue;fn()}',
    'for(const [k,fn] of m){if(k==="b")break;fn()}',
    'for(const [k,fn] of m){if(k==="a")fn()}',
    'for(const [,fn] of m.entries())fn()',
  ].entries())for (const [j,entries] of [
    'm.set("a",fail);m.set("b",ok)','m.set("a",ok);m.set("b",fail)',
    'm.set("a",fail);m.set("a",ok)','m.set("a",fail);m.delete("a")',
  ].entries())temporal(cases,'visitMap'+i+j,'const m=new Map();'+entries+';'+action)
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('seeded callback edits before, inside and after traversal',()=>{
  const cases=[]
  let seed=11781
  const pick=values=>{
    seed=(Math.imul(seed,1664525)+1013904223)>>>0
    return values[Math.floor(seed/4294967296*values.length)]
  }
  const edits=['a.pop()','a.shift()','a.reverse()','a.push(fail)','a[0]=ok','a.splice(0,1,fail)','a.fill(ok)','a.length=0','a.push(ok)']
  for(let i=0;i<320;i++){
    const init=pick(['[ok,fail]','[fail,ok]','[ok,ok]','[fail]','[ok]'])
    const pre=pick(edits)
    const change=pick(edits)
    const method=pick(['forEach','some','every','map'])
    const at=pick([0,1])
    const after=pick(['a[0]?.()','a.at(-1)?.()','for(const fn of a)fn()','void a'])
    const run=pick(['fn()','void fn'])
    const body='const a='+init+';'+pre+';a.'+method+'((fn,i)=>{if(i==='+at+')'+change+';'+run+';return '+(method==='every')+'});'+after
    temporal(cases,'visitSeed'+i,body)
  }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('map iteration respects key selection, exit order, and overwritten values',()=>{
  const cases=[]
  const loops=[
    'for(const [k,fn] of m){if(k==="a")break;fn()}',
    'for(const [k,fn] of m){if(k==="b")break;fn()}',
    'for(const [k,fn] of m){if(k==="a")continue;fn()}',
    'for(const [k,fn] of m){if(k==="a")return;fn()}',
    'for(const [k,fn] of m){if(k==="b")fn()}',
    'm.forEach((fn,k)=>{if(k==="a")fn()})',
  ]
  for(const [i,edit] of ['','m.set("a",ok)','m.delete("a");m.set("a",ok)','m.set("b",fail)'].entries())
    for(const [j,initial] of ['m.set("a",ok);m.set("b",fail)','m.set("b",ok);m.set("a",fail)','m.set("a",fail);m.set("b",ok)'].entries())
      for(const [k,loop] of loops.entries())
        temporal(cases,'keyExit'+i+j+k,'const m=new Map();'+initial+';'+edit+';'+loop)
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('independent generated histories distinguish snapshots, references and fresh bindings',()=>{
  const cases=[]
  let state=481531
  const pick=items=>{
    state=(Math.imul(state,1103515245)+12345)>>>0
    return items[Math.floor(state/4294967296*items.length)]
  }
  const edits=['a[0]=fail','a[0]=ok','a.reverse()','a.fill(ok)','a[1]=fail','a[1]=ok','a.push(ok)','a.unshift(fail)','a.splice(0,1,ok)','a.copyWithin(0,1)']
  const captures=['const run=()=>a[0]?.()','const run=()=>a.at(-1)?.()','const run=a[1]',
    'const b=a.slice();const run=()=>b[0]?.()','const b=Array.from(a);const run=()=>b.at(-1)?.()',
    'const b=a;const run=()=>b[1]?.()','const run=a[0]?.bind(undefined)']
  for(let n=0;n<384;n++) {
    const source=pick(['[ok,fail]','[fail,ok]','[ok,ok]','[fail,fail]'])
    const initial=pick(edits)
    const capture=pick(captures)
    const after=Array.from({length:1+pick([0,1,2,3])},()=>pick(edits)).join(';')
    const call=pick(['run?.()','if(flag)run?.()','const same=run;same?.()','void run'])
    temporal(cases,'captureHistory'+n,'const a='+source+';'+initial+';'+capture+';'+after+';'+call)
  }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('independent map sequences preserve ordering and identity across insertion, update, and removal',()=>{
  const cases=[]
  let state=329381
  const pick=items=>{
    state=(Math.imul(state,1664525)+1013904223)>>>0
    return items[Math.floor(state/4294967296*items.length)]
  }
  const edits=['m.set("a",fail)','m.set("b",fail)','m.set("c",fail)','m.set("a",ok)',
    'm.set("b",ok)','m.set("c",ok)','m.delete("a")','m.delete("b")','m.clear()']
  const reads=['m.get("b")?.()','for(const [k,fn] of m){if(k==="c")break;fn()}',
    'for(const [k,fn] of m.entries()){if(k==="a")continue;fn()}','m.forEach((fn,k)=>{if(k!=="c")fn()})',
    'for(const fn of m.values())fn()','const c=new Map(m);m.clear();c.get("a")?.()']
  for(let n=0;n<256;n++) {
    const mutations=Array.from({length:pick([3,4,5,6,7])},()=>pick(edits)).join(';')
    temporal(cases,'mapSequence'+n,'const m=new Map();'+mutations+';'+pick(reads))
  }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('optional selection and explicit function calls preserve time of capture',()=>{
  const cases=[]
  for(const [i,start] of ['[]','[ok]','[fail]'].entries())
    for(const [j,select] of ['a[0]','a.at(0)','a.shift()','a.pop()','a.find(x=>x===fail)'].entries())
      for(const [k,invoke] of [
        'SELECT?.call(undefined)','SELECT?.apply(undefined,[])','SELECT?.bind(undefined)()',
        'const run=SELECT?.bind(undefined);a[0]=ok;run?.()',
        'const run=SELECT?.bind(undefined);a[0]=fail;run?.()',
        'const run=SELECT?.bind(undefined);void run',
        'const run=()=>SELECT?.();a[0]=fail;run()',
        'const run=()=>SELECT?.();a[0]=ok;run()'
      ].entries())temporal(cases,'optional'+i+j+k,'const a='+start+';'+invoke.replace('SELECT',select))
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('exhaustive independent callback snapshot and collection read boundary',()=>{
  const cases=[]
  for(const [i,expr] of ['a[0]','a.at(-1)','a.find(x=>x===fail)','a.findLast(x=>x===ok)','a.slice(0,1)[0]'].entries())
    for(const [j,read] of ['const fn=EXPR','const fn=()=>EXPR?.()','const fn=EXPR?.bind(undefined)'].entries())
      for(const [k,edit] of ['a.reverse()','a.pop()','a.shift()','a.unshift(fail)','a.fill(ok)','a.splice(0,1,fail)'].entries())
        for(const [m,start] of ['[fail,ok]','[ok,fail]','[ok,ok]','[fail,fail]'].entries())
          temporal(cases,'access'+i+j+k+m,'const a='+start+';'+read.replace('EXPR',expr)+';'+edit+';fn?.()')
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('independent guarded reads from alternating container snapshots',()=>{
  const cases=[]
  for(const [i,setup] of [
    'm.set("a",ok);m.set("b",fail)','m.set("b",ok);m.set("a",fail)',
    'm.set("a",fail);m.set("b",fail)','m.set("a",ok);m.set("b",ok)'
  ].entries()) for(const [j,save] of [
    'const run=()=>m.get("a")?.()','const run=m.get("a")?.bind(undefined)',
    'const c=new Map(m);const run=()=>c.get("a")?.()','const run=m.get("a")',
  ].entries())for(const [k,edit] of ['m.delete("a")','m.set("a",ok)','m.set("a",fail)','m.clear()','m.set("b",fail)'].entries())
    for(const [r,invoke] of ['run?.()','const alias=run;alias?.()','if(flag)run?.()'].entries())
      temporal(cases,'mapClosure'+i+j+k+r,'const m=new Map();'+setup+';'+save+';'+edit+';'+invoke)
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('array loop boundaries respect break, continue and return before and after invocation',()=>{
  const cases=[]
  for (const [i,seed] of ['[ok,fail]','[fail,ok]','[ok,ok,fail]','[fail,fail]'].entries())
    for(const [j,guard] of ['fn===ok','fn===fail','i===0','i===1','i>0'].entries())
      for(const action of ['break','continue','return'])for(const [k,read] of [
        'if(TEST)ACTION;fn()','fn();if(TEST)ACTION'
      ].entries()){
        const body='const a='+seed+';let i=0;for(const fn of a){'+read.replace('TEST',guard).replace('ACTION',action)+';i++}'
        temporal(cases,'exit'+i+j+action+k,body)
      }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('bound function identity belongs to a creation, not the source method alone',()=>{
  const cases=[]
  for (const [i,create] of ['()=>fail.bind(undefined)','()=>()=>fail()','()=>fail'].entries())
    for (const [j,store] of ['make()','f'].entries())for(const [k,guard] of ['fn===g','fn!==g'].entries())
      temporal(cases,'identity'+i+j+k,'const make='+create+';const f=make();const g='+store+';const a=[f];a.filter(fn=>'+guard+').forEach(fn=>fn())')
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('distinct execution times through closures after map and array updates',()=>{
  const cases=[]
  for (const [i,first] of ['ok','fail'].entries())for(const [j,second] of ['ok','fail'].entries())
    for(const [k,mode] of ['direct','alias','wrapper','array'].entries())
      for (const [l,read] of ['a[0]?.()','m.get("x")?.()'].entries()){
        const invoke=['run()','alias()','wrap()','[run].forEach(fn=>fn())'][k]
        const body='const a=[ok];const m=new Map();m.set("x",ok);const run=()=>'+read+';const alias=run;const wrap=()=>run();a[0]='+first+';m.set("x",'+first+');'+invoke+';a[0]='+second+';m.set("x",'+second+');'+invoke
        temporal(cases,'timeline'+i+j+mode+l,body)
      }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('independent iterator exits at varied indices preserve callback order',()=>{
  const cases=[]
  let seed=8827
  const pick=values=>{
    seed=(Math.imul(seed,1664525)+1013904223)>>>0
    return values[Math.floor(seed/4294967296*values.length)]
  }
  for(let i=0;i<400;i++) {
    const values=Array.from({length:pick([1,2,3,4,5])},()=>pick(['ok','fail']))
    const condition=pick(['i===0','i===2','i>1','i<2','i!==2','fn===ok','fn!==fail','fn===fail'])
    const action=pick(['break','continue','return'])
    const branch='if('+condition+')'+action
    const command=pick([branch+';fn()','fn();'+branch])
    const seed='const a=['+values.join(',')+'];'
    temporal(cases,'iterator'+i,seed+'let i=0;for(const fn of a){'+command+';i++}')
  }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('independent binding comparison under aliasing and closure forwarding',()=>{
  const cases=[]
  for(const [i,source] of ['()=>fail.bind(undefined)','()=>()=>fail()','()=>fail','()=>ok'].entries())
    for(const [j,second] of ['make()','alias','f'].entries())
      for(const [k,op] of ['===','!=='].entries())for(const [l,actions] of [
        'a.find(fn=>fn OP other)?.()','a.findLast(fn=>fn OP other)?.()',
        'a.filter(fn=>fn OP other).forEach(fn=>fn())','a.forEach(fn=>{if(fn OP other)fn()})'
      ].entries()){
        const body='const make='+source+';const f=make();const alias=f;const other='+second+';const a=[alias];'+actions.replace(' OP ',op)
        temporal(cases,'fresh'+i+j+k+l,body)
      }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('independent execution schedules across captured collection reads',()=>{
  const cases=[]
  for(const [i,mutation] of ['a.reverse()','a.splice(0,1,ok)','a.push(fail)','a.fill(ok)','a.shift()'].entries())
    for(const [j,initial] of ['[fail,ok]','[ok,fail]','[ok,ok]'].entries())
      for (const [k,reader] of ['a.at(-1)?.()','a[0]?.()','a.find(fn=>fn===fail)?.()'].entries())
        for(const [l,invoke] of ['run()','second()','alias()','if(flag)run()'].entries()){
          const body='const a='+initial+';const run=()=>'+reader+';const alias=run;const second=()=>alias();'+mutation+';'+invoke
          temporal(cases,'schedule'+i+j+k+l,body)
        }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('independent write and read traces use the key and value at iteration time',()=>{
  const cases=[]
  let state=7181889
  const choose=options=>{
    state=(Math.imul(state,1664525)+1013904223)>>>0
    return options[Math.floor(state/4294967296*options.length)]
  }
  for(let n=0;n<320;n++){
    const start=choose(['[fail,ok,fail]','[ok,ok,fail]','[fail,ok]','[ok,fail]','[ok,ok]'])
    const mutate=choose(['a[0]=ok','a[1]=fail','a.reverse()','a.pop()','a.shift()','a.splice(0,1,fail)','a.fill(ok)'])
    const action=choose(['a.forEach((fn,i)=>{if(i===0)EDIT;fn()})','a.every((fn,i)=>{if(i===1)EDIT;fn();return i!==1})',
      'a.some((fn,i)=>{if(i===0)EDIT;fn();return i===1})','a.map((fn,i)=>{if(i===0)EDIT;fn()})'])
    const post=choose(['void a','a.at(0)?.()','a[1]?.()','for(const fn of a)fn()'])
    temporal(cases,'inPlace'+n,'const a='+start+';'+action.replace('EDIT',mutate)+';'+post)
  }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('additional boundary checks compare independent snapshots and live reads',()=>{
  const cases=[]
  for(const [n,initial] of ['[ok,fail]','[fail,ok]','[ok,ok]','[fail,fail]'].entries())
    for(const [i,copy] of ['a','a.slice()','Array.from(a)','a.concat([])'].entries())
      for(const [j,change] of ['a.reverse()','a.shift()','a.splice(0,1,ok)','a.fill(ok)','a[0]=fail'].entries())
        for(const [k,read] of ['b[0]?.()','b.at(-1)?.()','b.find(fn=>fn===fail)?.()'].entries())
          temporal(cases,'captures'+n+i+j+k,'const a='+initial+';const b='+copy+';const run=()=>'+read+';'+change+';run()')
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})
