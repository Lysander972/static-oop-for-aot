import {test} from 'node:test'
import {StaticDispatch} from 'static-oop-for-aot'
import {verify,temporal,temporalTypes,generated} from './aot-cases.mjs'

test('correlated boolean predicates and unreachable calls',()=>{
  const cases=[]
  for(const [i,test] of ['false','true','flag','!flag','flag && !flag','flag || !flag'].entries())
    for(const [j,form] of [
      'if(COND)fail()', '(COND)&&fail()', '(COND)||fail()', '(COND)?fail():ok()',
      'if(COND)return;fail()', 'if(flag){if(COND)fail()}', 'if(!flag)return;if(COND)fail()',
      'const task=(COND)?fail:ok;if(!flag)task()', 'const task=(COND)?fail:ok;if(flag)task()',
      'const invoke=()=>{if(COND)fail()};if(flag)invoke()',
    ].entries())temporal(cases,'predicate'+i+'_'+j,form.replace('COND',test))
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('two collections transferred by repeated splice and push',()=>{
  const cases=[]
  for(const [j,action] of ['b.push(...a.splice(0,1))','b.unshift(...a.splice(-1,1))','a.push(...b.splice(0,1))',
    'b.push(...a)','a.push(...b)','a.splice(0,1,...b)','b.splice(0,1,...a)'].entries())
    for(const [i,loop] of ['0','1','2','3'].entries())for(const side of ['a','b'])
      for(const index of [0,1,2,3,4,5]){
        const body='const a=[1,2];const b=[3];for(let i=0;i<'+loop+';i++){'+action+'}'+side+'['+index+']=7;'
        cases.push(generated('transfer'+j+i+side+index,body+'return '+side,body))
      }
  verify(cases,'static-oop/list-subscript',[])
})

test('two callback arrays transferred by nested mutations',()=>{
  const cases=[]
  for(const [i,seed] of ['[fail,ok]','[ok,fail]','[ok,ok]'].entries())for(const [j,action] of [
    'b.push(...a.splice(0,1))','b.unshift(...a.splice(-1,1))','b.push(...a.slice(0,1))',
    'b.push(...a)','a.splice(0,1,...b)','b.splice(0,1,...a)','b.push(a.pop()??ok)',
    'const moved=a.splice(0,1);b.push(...moved)',
  ].entries())for(const [k,use] of ['a[0]?.()','b[0]?.()','b.at(-1)?.()','for(const fn of a)fn()','for(const fn of b)fn()'].entries()){
    const body='const a='+seed+';const b=[ok];'+action+';'+use
    temporal(cases,'move'+i+j+k,body)
  }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('iteration-to-iteration transfer of live callbacks',()=>{
  const cases=[]
  for(const [i,start] of ['[fail,ok]','[ok,fail]','[ok,ok]'].entries())
    for(const [j,action] of ['b.push(...a.splice(0,1))','b.unshift(...a.splice(-1,1))',
      'b.push(...a.splice(0,1));a.push(...b.splice(0,1))','b.push(a.pop()??ok)',
      'b.push(a.shift()??ok)','a.push(...b);b.push(...a.splice(0,1))'].entries())
      for(const count of [0,1,2,3])for(const [k,read] of ['a[0]?.()','b[1]?.()','b.at(-1)?.()','for(const f of b)f()'].entries()){
        const body='const a='+start+';const b=[ok];for(let i=0;i<'+count+';i++){'+action+'}'+read
        temporal(cases,'multi'+i+j+count+k,body)
      }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('literal arguments, short circuit wrappers and mutually exclusive branches',()=>{
  const cases=[]
  const bodies=['if(on)task()', 'if(!on)return;task()', 'on&&task()', 'on||task()', 'on?task():ok()',
    'if(on){if(!on)task()}', 'if(on)return;if(on)task()', 'if(!on)task()']
  for(const [i,body] of bodies.entries())for(const [j,arg] of ['true','false','flag','!flag'].entries())
    for(const [k,call] of ['run(VAL,fail)','if(flag)run(VAL,fail)','if(!flag)run(VAL,fail)'].entries()){
      const source='const run=(on,task)=>{'+body+'};'+call.replace('VAL',arg)
      const typed=source.replace('(on,task)','(on:boolean,task:()=>void)').replaceAll(/\b(fail|ok)\b/g,'Work.$1')
      cases.push(generated('arg'+i+j+k,source,typed))
    }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('guarded bulk writes with typed forwarders in another file',()=>{
  const cases=[]
  for(const [i,guard] of ['flag','!flag','flag&&false','flag||true'].entries())
    for(const [j,call] of ['send(V,put,item,p)','if(flag)send(V,put,item,p)','if(!flag)send(V,put,item,p)'].entries())
      for(const [k,source] of ['Object.assign','local'].entries())for(const [l,patch] of ['{run:()=>9}','{amount:2}'].entries()){
        const actual=call.replace('V',guard)
        const exercise=Function('flag','send','put','item','p',actual+';return item.run()')
        const results=[false,true].map(flag=>exercise(flag,(on,fn,a,p)=>{if(on)fn(a,p)},k?x=>x:Object.assign,
          {amount:0,run:()=>1},l?{amount:2}:{run:()=>9}))
        cases.push(['send'+i+j+k+l,'(flag:boolean,item:Item){const p='+patch+';const put:Write='+source+';'+actual+'}',results.includes(9)])
      }
  verify(cases,StaticDispatch.rule,["import {send,local,Item,type Write} from './aot-sources.js'"],[
    'export interface Write {(a:object,b:object):object}',
    'export class Item {amount=0;run(){return 1}}',
    'export function local(a:object,p:object){return a}',
    'export function send(on:boolean,put:Write,a:Item,p:object){if(on)put(a,p)}',
  ])
})

test('seeded three-way transfers preserve mutation order',()=>{
  const cases=[]
  let seed=270331
  const choose=items=>{
    seed=(Math.imul(seed,1664525)+1013904223)>>>0
    return items[Math.floor(seed/4294967296*items.length)]
  }
  const arrays=['a','b','c']
  for(let i=0;i<320;i++){
    const start=arrays.map(a=>'const '+a+'='+choose(['[ok,fail]','[fail,ok]','[ok]','[fail]'])).join(';')
    const turns=choose([1,2,3,4])
    const edits=Array.from({length:choose([2,3,4])},()=>{
      const from=choose(arrays)
      const to=choose(arrays.filter(x=>x!==from))
      const value=choose(['...X.splice(0,1)','...X.splice(-1,1)','X.pop()??ok','X.shift()??ok','...X.slice(0,1)']).replace('X',from)
      return to+'.'+choose(['push','unshift'])+'('+value+')'
    })
    const read=choose(arrays)+choose(['[0]?.()','[1]?.()','.at(-1)?.()','.forEach(x=>x())'])
    const body=start+';for(let i=0;i<'+turns+';i++){'+edits.join(';')+'}'+read
    cases.push(generated('transferSeed'+i,body,body.replaceAll(/\b(fail|ok)\b/g,'Work.$1')))
  }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('composed guards through a second callable preserve reachable invocation',()=>{
  const cases=[]
  for(const [i,op] of ['x&&y','x||y','!x&&y','x===y','x!==y','x?y:false','x?!y:y'].entries())
    for(const [j,args] of ['true,false','false,true','flag,flag','flag,!flag','!flag,false'].entries())
      for(const [k,guard] of ['','if(flag)','if(!flag)'].entries()){
        const body='const inner=(x,y,task)=>{if('+op+')task()};const outer=(a,b,fn)=>inner(a,b,fn);'+guard+'outer('+args+',fail)'
        const typed=body.replace('(x,y,task)','(x:boolean,y:boolean,task:()=>void)').replace('(a,b,fn)','(a:boolean,b:boolean,fn:()=>void)').replace('fail','Work.fail')
        cases.push(generated('booleans'+i+j+k,body,typed))
      }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('fixed-count updates use the current iteration and control transfer',()=>{
  const callbacks=[],lengths=[]
  for(const [i,step] of ['if(i===1)continue','if(i===1)break','if(i<1)continue','if(i>1)break'].entries())
    for (const n of [0,1,2,3,4])for(const [k,action] of ['a.pop()','a.push(fail)','a.unshift(fail)','a.splice(0,1)'].entries()){
      const source='const a=[ok,fail,ok];for(let i=0;i<'+n+';i++){'+step+';'+action+'}'
      for(const [j,read] of ['a[0]?.()','a[1]?.()','a.at(-1)?.()'].entries())
        temporal(callbacks,'step'+i+n+k+j,source+read)
      for(const index of [1,2,3,4]){
        const body=source.replaceAll('ok','0').replaceAll('fail','1')+'a['+index+']=7;'
        lengths.push(generated('step'+i+n+k+index,body+'return a',body))
      }
    }
  verify(lengths,'static-oop/list-subscript',[])
  verify(callbacks,'static-oop/checked-exceptions',temporalTypes)
})

test('guarded nested mutation sequences match the branch that actually runs',()=>{
  const cases=[]
  for(const [i,setup] of ['[ok,fail]','[fail,ok]','[ok]','[fail]'].entries())
    for(const [j,edit] of ['flag&&b.push(...a.splice(0,1))','flag||b.push(...a.splice(0,1))',
      'flag?b.push(...a.splice(0,1)):b.push(ok)','if(flag)b.push(...a.splice(0,1))',
      'const count=flag&&b.push(...a.splice(0,1));void count'].entries())
      for(const [k,guard] of ['if(flag)','if(!flag)',''].entries())
        for(const [l,read] of ['a[0]?.()','b[1]?.()','a.at(-1)?.()'].entries()){
          const body='const a='+setup+';const b=[ok];'+edit+';'+guard+read
          temporal(cases,'guarded'+i+j+k+l,body)
        }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('nested calls keep receiver and arguments in evaluation order',()=>{
  const cases=[]
  for(const [i,setup] of ['[ok,fail]','[fail,ok]','[ok]','[fail]'].entries())
    for(const [j,edit] of ['a.push(a.shift()??ok)','a.unshift(a.pop()??ok)','a.push(...a.splice(0,1))',
      'a.unshift(...a.splice(-1,1))','a.push(...a.slice(0,1))','a.push(...a)'].entries())
      for(const [k,read] of ['a[0]?.()','a[1]?.()','a.at(-1)?.()','a[2]?.()'].entries())
        temporal(cases,'rotate'+i+j+k,'const a='+setup+';'+edit+';'+read)
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('boolean arguments govern callback execution across re-exports',()=>{
  const cases=[]
  const definitions=[
    "import {CheckedException} from 'static-oop-for-aot'",
    'class Failure extends CheckedException {private readonly kind=1}',
    'export class Task {',
    '/** @throws {Failure} */',
    'static fire():void{throw new Failure()}',
    'static idle(){}',
    '}',
    'const execute=(active:boolean, callback:()=>void)=>{if(active)callback()}',
    'export { execute as perform }',
    'export function outer(flag:boolean,task:()=>void){execute(!flag,task)}',
  ]
  for(const [i,fn] of ['perform','outer'].entries())
    for(const [j,source] of ['Task.fire','Task.idle'].entries())
      for(const [k,value] of ['true','false','flag','!flag'].entries())
        for(const [l,guard] of ['if(flag)','if(!flag)',''].entries()){
          const call=guard+fn+'('+value+','+source+')'
          const body='const perform=(on,fn)=>{if(on)fn()};const outer=(flag,fn)=>perform(!flag,fn);'+call.replace('Task.fire','fail').replace('Task.idle','ok')
          cases.push(generated('forwarded'+i+j+k+l,body,call))
        }
  verify(cases,'static-oop/checked-exceptions',["import {perform,outer,Task} from './aot-sources.js'"],definitions)
})

test('guarded bulk operations agree with actual invocation on the same path',()=>{
  const cases=[]
  for(const [i,branch] of ['if(guard)op(a,p)','guard&&op(a,p)','guard||op(a,p)','guard?op(a,p):void 0','if(!guard)return;op(a,p)'].entries())
    for(const [j,act] of ['true','false','flag','!flag','flag&&false','flag||true'].entries())
      for(const [k,guard] of ['','if(flag)','if(!flag)'].entries())for(const [m,fn] of ['Object.assign','Other.assign'].entries()){
        const body='const run=(guard,op)=>{'+branch+'};'+guard+'run('+act+','+fn+')'
        const execute=Function('flag','Other','a','p',body+';return a.read()')
        const observed=[false,true].some(flag=>execute(flag,{assign:x=>x},{read:()=>0},{read:()=>9})===9)
        cases.push(['writePath'+i+j+k+m,'(a:Item,flag:boolean){const p={read:()=>9};'+body.replace('guard,op','guard:boolean,op:Write')+'}',observed])
      }
  verify(cases,StaticDispatch.rule,[
    'interface Write {(a:object,p:object):object}',
    'class Other {static assign(a:object,p:object){return a}} class Item {read(){return 0}}',
  ])
})

test('receiver alternatives and subsequent mutations use the correct owner',()=>{
  const callbacks=[],bounds=[]
  for(const [i,seed] of ['[fail,ok]','[ok,fail]','[ok,ok]'].entries())
    for(const [j,source] of ['flag?a:b','flag?a:a.slice()','flag?b:a','flag?a.slice():a'].entries())
      for(const [k,edit] of ['target.pop()','target.push(fail)','target[0]=fail','target[0]=ok','target.reverse()'].entries())
        for(const side of ['a','b','target']){
          const body='const a='+seed+';const b=[ok];const target='+source+';'+edit+';'
          for(const pos of [0,1])temporal(callbacks,'which'+i+j+k+side+pos,body+side+'['+pos+']?.()')
          for(const pos of [1,2]){
            const code=body.replaceAll('fail','1').replaceAll('ok','0')+side+'['+pos+']=8;'
            bounds.push(generated('length'+i+j+k+side+pos,code+'return '+side,code))
          }
        }
  const failures=[]
  for (const check of [
    ()=>verify(bounds,'static-oop/list-subscript',[]),
    ()=>verify(callbacks,'static-oop/checked-exceptions',temporalTypes),
  ]) {
    try {check()} catch(error) {failures.push(error.message)}
  }
  if (failures.length) throw new Error(failures.join('\n'))
})

test('short circuit conditions at call and mutation sites produce consistent array lengths',()=>{
  const cases=[]
  for(const [i,test] of ['flag','!flag','true','false','flag&&false','flag||true'].entries())
    for(const [j,action] of ['(COND)&&a.pop()','(COND)||a.pop()','(COND)&&a.push(3)','(COND)||a.push(3)'].entries())
      for(const [k,when] of ['if(flag)','if(!flag)',''].entries())
        for(const pos of [1,2,3]){
          const body='const a=[1,2];'+action.replace('COND',test)+';'+when+'a['+pos+']=5;'
          cases.push(generated('logical'+i+j+k+pos,body+'return a',body))
        }
  verify(cases,'static-oop/list-subscript',[])
})

test('re-exported closures and explicit function types preserve write identity',()=>{
  const cases=[]
  const provider=[
    'export interface Write {(target:object,patch:object):object}',
    'export class Item {value=0;run(){return 1}}',
    'const patch:Write=Object.assign',
    'const keep:Write=(target,source)=>target',
    'export {patch as update,keep as other}',
    'export function apply(put:Write,a:Item,p:object){put(a,p)}',
    'export function defer(put:Write,a:Item,p:object){return ()=>put(a,p)}',
  ]
  for(const [i,op] of ['update','other'].entries())for(const [j,call] of [
    'put(a,p)','apply(put,a,p)','const f=defer(put,a,p);f()','const f=defer(put,a,p);void f',
    'const op=put.bind(Object);op(a,p)','put.apply(Object,[a,p])','const ops=[put];ops[0]?.(a,p)',
  ].entries())for(const [k,p] of ['{run:()=>7}','{value:3}'].entries()){
    cases.push(['source'+i+j+k,'(a:Item):void{const put:Write='+op+';const p='+p+';'+call+'}',i===0&&j!==3&&k===0])
  }
  verify(cases,StaticDispatch.rule,["import {type Write,Item,apply,defer,update,other} from './aot-sources.js'"],provider)
})
