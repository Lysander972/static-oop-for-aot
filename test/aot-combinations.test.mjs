import {test} from 'node:test'
import {StaticDispatch} from 'static-oop-for-aot'
import {verify,temporal,temporalTypes,generated} from './aot-cases.mjs'

function sequence(seed) {
  let state=seed
  return options=>{
    state=(Math.imul(state,1664525)+1013904223)>>>0
    return options[Math.floor(state*options.length/4294967296)]
  }
}

test('paired transfers with stable decisions match execution',()=>{
  const pick=sequence(57263)
  const calls=[],bounds=[]
  for(let n=0;n<360;n++){
    const start='const a='+pick(['[fail,ok]','[ok,ok]','[ok,fail]','[fail]'])+';const b='+pick(['[fail]','[ok]','[ok,fail]'])+';'
    const callsInLoop=Array.from({length:pick([1,2,3])},()=>{
      const [from,to]=pick([['a','b'],['b','a']])
      const entry=pick(['...X.splice(0,1)','...X.splice(-1,1)','...X.slice(0,2)','...X.slice(-1)']).replace('X',from)
      return to+'.'+pick(['push','unshift'])+'('+entry+')'
    }).join(';')
    const text=start+'for(let i=0;i<'+pick([0,1,2,3])+';i++){'+callsInLoop+'}'
    const target=pick(['a','b'])
    const query=pick(['[0]?.()','[1]?.()','.at(-1)?.()','.forEach(f=>f())'])
    temporal(calls,'calls'+n,text+target+query)
    const body=text.replaceAll('fail','1').replaceAll('ok','0')+target+'['+pick([0,1,2,3,4,5,6])+']=9;'
    bounds.push(generated('bounds'+n,body+'return '+target,body))
  }
  verify(calls,'static-oop/checked-exceptions',temporalTypes)
  verify(bounds,'static-oop/list-subscript',[])
})

test('independent combined guards across forwarders',()=>{
  const pick=sequence(821157)
  const cases=[]
  for(let n=0;n<320;n++){
    const guard=pick(['x','y','!x','x&&!y','x||!y','x!==y','x===y','x?y:!y','x&&y','!x&&!y'])
    const input=()=>pick(['true','false','flag','!flag'])
    const call=pick(['if(flag)','if(!flag)',''])+'run('+input()+','+input()+',fail)'
    const body='const run=(x,y,f)=>{if('+guard+')f()};'+call
    const typed=body.replace('(x,y,f)','(x:boolean,y:boolean,f:()=>void)').replace('fail','Work.fail')
    cases.push(generated('logic'+n,body,typed))
  }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('sequential insertions and removals saturate at zero on each step',()=>{
  const cases=[]
  const choices=['a.pop()','a.shift()','a.push(1)','a.unshift(1)']
  for(const [i,first] of choices.entries())for(const [j,last] of choices.entries())
    for(const [n,seed] of ['[]','[1]','[1,2]'].entries())for(const repeat of [0,1,2,4])
      for(const slot of [0,1,2,3,4]){
        const body='const a='+seed+';for(let i=0;i<'+repeat+';i++){'+first+';'+last+'}a['+slot+']=9;'
        cases.push(generated('saturate'+i+j+n+repeat+slot,body+'return a',body.replace('const a=', 'const a:number[]=')))
      }
  verify(cases,'static-oop/list-subscript',[])
})

test('short circuit effects on several reads of the same variable',()=>{
  const cases=[]
  for(const [i,start] of ['[ok,fail]','[fail,ok]','[ok,ok]'].entries())
    for(const [j,first] of ['flag&&a.pop()','!flag&&a.shift()','flag||a.push(fail)','if(flag)a.unshift(fail)'].entries())
      for(const [k,last] of ['if(flag)a.fill(ok)','if(!flag)a.pop()','flag&&a.reverse()','!flag&&a.push(fail)'].entries())
        for(const [n,read] of ['a[0]?.()','a.at(-1)?.()','for(const fn of a)fn()'].entries())
          temporal(cases,'paths'+i+j+k+n,'const a='+start+';'+first+';'+last+';'+read)
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('adjacent actions of one writer through aliases and re-exports',()=>{
  const cases=[]
  for(const [i,writer] of ['native','noop'].entries())for(const [j,operation] of [
    'write(a,p)','write.call(Object,a,p)','write.apply(Object,[a,p])','const f=write.bind(Object);f(a,p)',
    'const ops=[write];for(const op of ops)op(a,p)','const b={write};b.write(a,p)',
  ].entries())for(const [k,patch] of ['{run:()=>7}','{id:3}'].entries()){
    const body='const write:Write='+writer+';const p='+patch+';'+operation
    cases.push(['ref'+i+j+k,'(a:Item){'+body+'}',i===0&&k===0])
  }
  verify(cases,StaticDispatch.rule,["import {put as native,skip as noop,Item,type Write} from './aot-sources.js'"],[
    'export class Item {id=1;run(){return this.id}}',
    'export interface Write {(t:object,s:object):object}',
    'const copy:Write=Object.assign;const ignore:Write=(a,b)=>a;export {copy as put, ignore as skip}',
  ])
})

test('negative offsets select relative to each branch length',()=>{
  const cases=[]
  for(const [i,initial] of ['[ok,fail]','[fail,ok]','[fail]','[ok,fail,ok]'].entries())
    for(const [j,edit] of ['a.pop()','a.shift()','a.push(ok)','a.unshift(fail)'].entries())
      for(const [k,use] of ['a.at(-1)?.()','a.at(-2)?.()','a.slice(-1)[0]?.()','a.slice(-2).at(-1)?.()'].entries()){
        temporal(cases,'offset'+i+j+k,'const a='+initial+';if(flag)'+edit+';'+use)
      }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('copies preserve offsets through empty and nonempty paths',()=>{
  const pick=sequence(150331)
  const calls=[],bounds=[]
  for(let n=0;n<420;n++){
    const start='const a='+pick(['[ok,fail]','[fail,ok]','[fail]','[ok]','[ok,fail,ok]'])+';if(flag)'+pick(['a.pop()','a.shift()','a.push(ok)','a.unshift(fail)','a.splice(0,2)','a.push(ok,fail)'])+';'
    const transform=pick(['a.slice(-1)','a.slice(-2,1)','a.slice(0,-1)','a.slice(1)','a.slice().reverse()','a.concat([ok])','[...a,fail]','Array.from(a)'])
    const copy=pick(['.slice(-2)','.reverse()','.concat([fail])','.slice(-2,1)','.slice(1)',''])
    const text=start+'const b='+transform+copy+';'+pick(['b.push(ok);','b.unshift(fail);','b.pop();',''])
    const use=pick(['b.at(-1)?.()','b.at(-2)?.()','b[0]?.()','b[1]?.()','b.slice(-1)[0]?.()','b.pop()?.()','b.forEach(f=>f())'])
    temporal(calls,'copy'+n,text+use)
    const body=text.replaceAll('fail','1').replaceAll('ok','0')+'b['+pick([0,1,2,3])+']=9;'
    bounds.push(generated('width'+n,body+'return b',body))
  }
  verify(calls,'static-oop/checked-exceptions',temporalTypes)
  verify(bounds,'static-oop/list-subscript',[])
})

test('stored writers follow copies and selection at the time of use',()=>{
  const pick=sequence(0x8755d1)
  const cases=[]
  for(let n=0;n<384;n++){
    const start='const a='+pick(['[ok,fail]','[fail,ok]','[fail]','[ok]','[ok,fail,ok]'])+';if(flag)'+pick(['a.pop()','a.shift()','a.push(ok)','a.unshift(fail)','a.splice(0,2)','a.push(ok,fail)'])+';'
    const copy=pick(['a.slice(-1)','a.slice(-2,1)','a.splice(-2,1)','a.slice(1)','a.slice().reverse()','a.concat([ok])','[...a,fail]','Array.from(a)'])
    const text=start+'const b='+copy+';'+pick(['b.push(ok);','b.unshift(fail);','b.pop();','a.fill(ok);',''])
    const use=pick(['b.at(-1)?.(x,p)','b.at(-2)?.(x,p)','b[0]?.(x,p)','b[1]?.(x,p)','for(const f of b)f(x,p)','b.forEach(f=>f(x,p))'])
    const body=text+use
    const run=Function('fail','ok','flag','x','p',body+';return x.run()')
    const rejected=[true,false].map(flag=>run(Object.assign,x=>x,flag,{run:()=>0},{run:()=>1})).includes(1)
    cases.push(['stored'+n,'(x:Target,flag:boolean):void{const fail:Write=Object.assign;const ok:Write=Ops.local;const p={run:()=>1};'+body.replace('const a=','const a:Write[]=')+'}',rejected])
  }
  verify(cases,StaticDispatch.rule,[
    'class Target {run(){return 0}}',
    'interface Write {(x:object,y:object):object}',
    'class Ops {static local(x:object,y:object){return x}}',
  ])
})

test('aliased edits, conditional copies and missing callback defaults',()=>{
  const pick=sequence(0xa33b)
  const cases=[]
  for(let n=0;n<400;n++){
    const start='const a='+pick(['[ok,fail]','[fail,ok]','[ok]','[fail]'])+';if(flag)'+pick(['a.pop()','a.shift()','a.push(ok)','a.unshift(fail)'])+';'
    const copy=pick(['a.reverse()','a.slice().reverse()','a.slice(-1)','a.splice(0,1)','a.concat([ok])','Array.from(a)','[...a]'])
    const edit=pick(['b.pop()','b.push(ok)','a.fill(ok)','a.unshift(fail)','b.reverse()'])
    const text=start+'const b='+copy+';'+pick(['if(flag)','if(!flag)',''])+edit+';'
    const query=pick(['b.at(-1)','b[0]','b.shift()','b.pop()','a[1]','a.at(-2)'])
    const body=text+'('+query+'??'+pick(['fail','ok'])+')()'
    temporal(cases,'defaulted'+n,body)
  }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('traversal order survives equal length branches',()=>{
  const pick=sequence(82165)
  const cases=[]
  for(let n=0;n<320;n++){
    const start='const a='+pick(['[ok,fail]','[fail,ok]','[fail]','[ok,ok,fail]'])+';if(flag)'+pick(['a.reverse()','a.fill(ok)','a.shift()','a.pop()','a.unshift(fail)','a.copyWithin(1,0)'])+';'
    const query=pick(['a.some(f=>{f();return f===ok})','a.every(f=>{f();return f!==ok})','a.filter(f=>f===fail)[0]?.()','a.find(f=>true)?.()','a.findLast(f=>true)?.()','a.filter((f,i)=>i===0).at(-1)?.()','a.map(f=>f).at(-1)?.()'])
    temporal(cases,'visit'+n,start+query)
  }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('independent loop controls with multiple reachable iterations',()=>{
  const pick=sequence(12435)
  const cases=[]
  for(let i=0;i<432;i++){
    const seed=pick(['[1,2]','[1]','[1,2,3]'])
    const count=pick([0,1,2,3,4,5])
    const guard=pick(['i===0','i===1','i>1','i<2'])
    const op=pick(['a.push(0)','a.pop()','a.unshift(0)','a.shift()','a.splice(-1,1)','a.splice(0,1,2,3)'])
    const code='const a='+seed+';for(let i=0;i<'+count+';i++){if('+guard+')'+pick(['break','continue'])+';'+op+'}a['+pick([0,1,2,3,4,5])+']=0;'
    cases.push(generated('loop'+i,code+'return a',code))
  }
  verify(cases,'static-oop/list-subscript',[])
})
