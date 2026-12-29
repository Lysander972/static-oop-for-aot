import {test} from 'node:test'
import {verify,generated,temporal,temporalTypes} from './aot-cases.mjs'
import {StaticDispatch} from 'static-oop-for-aot'

test('one generated edit history agrees across callback, layout and method checks',()=>{
  let seed=0x57d18
  const pick=a=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return a[Math.floor(seed*a.length/4294967296)]}
  const callbacks=[],bounds=[],writers=[]
  for(let i=0;i<512;i++){
   const initial=pick(['[ok,fail,ok]','[fail,ok]','[ok,ok,fail]','[fail,fail]'])
   const edit=()=>pick(['a.reverse()','a.shift()','a.pop()','a.fill(ok)','a.fill(fail,1)','a.push(fail)','a.unshift(ok)','a.splice(0,1,fail)','a.copyWithin(0,1)'])
   const before=Array.from({length:pick([1,2,3,4])},edit).join(';')
   const after=Array.from({length:pick([1,2,3])},edit).join(';')
   const read=pick(['a.at(-1)','a[0]','a[1]'])
   const bind=pick(['const fn='+read,'const fn='+read+'?.bind(undefined)','const fn=()=>'+read+'?.()'])
   const body='const a='+initial+';'+before+';'+bind+';'+after+';'+pick(['fn?.()','if(flag)fn?.()','const x=fn;x?.()'])
   temporal(callbacks,'holdC'+i,body)
   const array=('const a='+initial+';'+before+';'+after+';').replaceAll('fail','1').replaceAll('ok','2')
   const write='const b='+pick(['a.slice()','a.reverse()','a','Array.from(a)'])+';'+pick(['b.pop()','b.push(3)','b.splice(0,2)','a.push(5)','a.shift()'])+';'
   const dest=pick(['a','b'])
   const source=array+write+dest+'['+pick([0,1,2,3,4])+']=7;'
   bounds.push(generated('holdL'+i,source+'return '+dest,source))
   const writer='const a='+initial+';'+before+';'+after+';'+pick(['a[0]?.(target,patch)','a.at(-1)?.(target,patch)','for(const f of a)f(target,patch)','a.forEach(f=>f(target,patch))'])
   const invalid=Function('fail','ok','target','patch',writer+';return target.run()')(Object.assign,x=>x,{run:()=>0},{run:()=>1})===1
   writers.push(['holdW'+i,'(target:Target):void{const fail:Write=Object.assign;const ok:Write=Ops.local;const patch={run:()=>1};'+writer.replace('const a=','const a:Write[]=')+'}',invalid])
  }
  verify(callbacks,'static-oop/checked-exceptions',temporalTypes)
  verify(bounds,'static-oop/list-subscript',[])
  verify(writers,StaticDispatch.rule,[
    'class Target {run(){return 0}}',
    'interface Write {(x:object,y:object):object}',
    'class Ops {static local(x:object,y:object){return x}}',
  ])
})
