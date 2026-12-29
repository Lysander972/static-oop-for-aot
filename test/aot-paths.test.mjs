import {test} from 'node:test'
import {StaticDispatch} from 'static-oop-for-aot'
import {verify,generated,temporal,temporalTypes} from './aot-cases.mjs'

function programs(seed,count,mode) {
  const inside=mode==='block'
  const short=mode==='short'
  let state=seed
  const pick=items=>{
    state=(Math.imul(state,1103515245)+12345)>>>0
    return items[Math.floor(state*items.length/4294967296)]
  }
  const calls=[],writes=[],widths=[]
  for(let n=0;n<count;n++){
    const initial=pick(['[fail,ok]','[ok,fail]','[ok]','[fail]','[ok,fail,ok]'])
    const first=pick(['a.shift()','a.pop()','a.unshift(fail)','a.push(ok)','a.reverse()','a.fill(ok)'])
    const copy=pick(mode==='chain'
      ? ['a.slice().fill(ok)','a.slice().copyWithin(0,1)','a.slice(-2).fill(fail,0,1)','[ok,...a].reverse()','a.slice(-2).reverse()','a.splice(-1,2)','a.concat([ok,fail])','Array.from(a).reverse()']
      : ['a','a.reverse()','a.slice(-2,1)','[...a,ok]','a.slice().reverse()','a.splice(-2,1)','a.concat([fail])','Array.from(a)'])
    const next=pick(mode==='transfer'
      ? ['a.push(...b.slice(-1))','b.unshift(...a.splice(0,1))','a.push(...b)','b.push(...a.slice(0,1))','a.unshift(...b.splice(-1,1))','b.splice(0,1,...a.slice(-2))']
      : mode==='chain'
      ? ['a.shift()','b.copyWithin(0,1)','b.push(fail)','b.unshift(ok)','b.fill(fail,1)','a.reverse()','b.splice(0,1,ok)']
      : ['a.pop()','b.shift()','b.push(ok)','b.unshift(fail)','b.reverse()','a.fill(fail)','b.splice(-1,1,ok)'])
    const start='const a='+initial+';'+(short?'flag&&':'if(flag)')+first+';const b='+copy+';'
    const text=inside?start:start+pick(short?['flag||','flag&&','']:['if(flag)','if(!flag)',''])+next+';'
    const array=pick(['a','b'])
    const access=array+pick(['[0]','[1]','.pop()','.shift()','.at(-1)','.at(-2)'])
    const guard=inside?pick(['if(flag){','if(!flag){'])+next+';':pick(['if(flag)','if(!flag)','',''])
    const end=inside?'}':''
    temporal(calls,'call'+n,text+guard+access+'?.()'+end)
    const write=text+guard+access+'?.(x,p)'+end
    const run=Function('fail','ok','flag','x','p',write+';return x.run()')
    const invalid=[false,true].map(flag=>run(Object.assign,x=>x,flag,{run:()=>0},{run:()=>1})).includes(1)
    writes.push(['write'+n,'(x:Target,flag:boolean):void{const fail:Write=Object.assign;const ok:Write=Ops.local;const p={run:()=>1};'+write.replace('const a=','const a:Write[]=')+'}',invalid])
    const numeric=(text+guard).replaceAll('fail','0').replaceAll('ok','1')+array+'['+pick([0,1,2,3,4])+']=9;'+end
    widths.push(generated('size'+n,numeric+'return '+array,numeric))
  }
  return {calls,writes,widths}
}

for(const [label,sample] of [
  ['after guards',programs(0x291ab,384,'if')],
  ['inside guards',programs(115753,420,'block')],
  ['after short circuit',programs(251931,360,'short')],
  ['after chained edits',programs(344743,330,'chain')],
  ['after transfers',programs(653206,360,'transfer')],
]){
  test('callback copies '+label,()=>verify(sample.calls,'static-oop/checked-exceptions',temporalTypes))
  test('dense writes '+label,()=>verify(sample.widths,'static-oop/list-subscript',[]))
  test('method replacement '+label,()=>verify(sample.writes,StaticDispatch.rule,[
    'class Target {run(){return 0}}',
    'interface Write {(x:object,y:object):object}',
    'class Ops {static local(x:object,y:object){return x}}',
  ]))
}
