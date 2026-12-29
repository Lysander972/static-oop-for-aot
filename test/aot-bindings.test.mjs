import {test} from 'node:test'
import {verify,temporal,temporalTypes,generated} from './aot-cases.mjs'
import {StaticDispatch} from 'static-oop-for-aot'

for(const parameter of [false,true]) test((parameter?'parameter':'local')+' destructuring uses the snapshot at binding',()=>{
  const cases=[]
  for(const [i,seed] of ['[]','[fail]','[ok]','[ok,fail]','[fail,ok]'].entries())
    for(const [j,edit] of ['','a.shift();','if(flag)a.pop();','a.unshift(ok);','a.reverse();'].entries())
      for(const [k,[pattern,use]] of [
        ['f','f?.()'],[',f','f?.()'],['f=fail','f()'],[',f=ok','f()'],
        ['...r','r[0]?.()'],[',...r','r.at(-1)?.()'],['f,...r','r[0]?.()'],
        ['f=(fail(),ok)','void f'],[',f=(fail(),ok)','void f'],
      ].entries()){
        const start='const a='+seed+';'+edit
        const body=parameter
          ? 'const run=(['+pattern+'])=>{a.fill(ok);'+use+'};run(a)'
          : 'const ['+pattern+']=a;a.fill(ok);'+use
        temporal(cases,'bind'+i+j+k,start+body)
        if(parameter)cases.at(-1)[1]=cases.at(-1)[1].replace('])=>',']:readonly (()=>void)[])=>')
      }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('default arguments select only the supplied or missing value',()=>{
  const cases=[]
  for(const [i,arg] of ['','undefined','void 0','ok','fail','flag?undefined:ok','flag?fail:undefined'].entries())
    for(const [j,init] of ['fail','ok','(fail(),ok)'].entries())
      for(const [k,action] of ['f()','void f'].entries())
        temporal(cases,'default'+i+j+k,'const run=(f='+init+')=>{'+action+'};run('+arg+')')
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

const restCalls=[],restBounds=[],restWrites=[]
for(const [i,seed] of ['[fail]','[ok,fail]','[fail,ok]'].entries())
  for(const [j,edit] of ['a.shift();','if(flag)a.pop();','a.unshift(fail);'].entries())
    for(const [k,pattern] of ['...r',',...r'].entries())
      for(const [l,action] of ['r.reverse()','r.shift()','r.push(fail)','r.fill(ok)','a.pop()','r.unshift(ok)'].entries())
        for(const [m,query] of ['r[0]','r.at(-1)','r[1]'].entries()){
          const n='case'+i+j+k+l+m
          const start='const a='+seed+';'+edit+'const ['+pattern+']=a;'+action+';'
          temporal(restCalls,n,start+query+'?.()')
          const numeric=start.replaceAll('fail','1').replaceAll('ok','0')+'r['+(m+1)+']=9;'
          restBounds.push(generated(n,numeric+'return r',numeric))
          const write=start+query+'?.(x,p)'
          const run=Function('fail','ok','flag','x','p',write+';return x.run()')
          const rejected=[false,true].map(flag=>run(Object.assign,x=>x,flag,{run:()=>0},{run:()=>1})).includes(1)
          restWrites.push([n,'(x:Target,flag:boolean):void{const fail:Write=Object.assign;const ok:Write=Ops.local;const p={run:()=>1};'+write.replace('const a=','const a:Write[]=')+'}',rejected])
        }
test('rest array callbacks after edits',()=>verify(restCalls,'static-oop/checked-exceptions',temporalTypes))
test('rest array dense prefix after edits',()=>verify(restBounds,'static-oop/list-subscript',[]))
test('rest array writers after edits',()=>verify(restWrites,StaticDispatch.rule,[
  'class Target {run(){return 0}}',
  'interface Write {(x:object,y:object):object}',
  'class Ops {static local(x:object,y:object){return x}}',
]))

test('object binding defaults distinguish missing and supplied properties',()=>{
  const cases=[]
  for(const [i,source] of ['{}','{fn:ok}','{fn:fail}','{fn:undefined}','{fn:flag?ok:undefined}'].entries())
    for(const [j,init] of ['fail','ok','(fail(),ok)'].entries())
      for(const [k,action] of ['f()','void f'].entries())
        for(const parameter of [false,true]){
          const pattern='{fn:f='+init+'}'
          const body=parameter?'const run=('+pattern+')=>{'+action+'};run('+source+')':
            'const '+pattern+'='+source+';'+action
          const type=':{fn?:(()=>void)|undefined}'
          const typed=body.replace(pattern,pattern+type).replaceAll(/\b(fail|ok)\b/g,'Work.$1')
          cases.push(generated('object'+i+j+k+Number(parameter),body,typed))
        }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('explicit undefined in an occupied slot still selects the default',()=>{
  const cases=[]
  for(const [i,source] of ['undefined','ok','fail','flag?undefined:ok','flag?fail:undefined'].entries())
    for(const [j,edit] of ['','a.reverse();','a.shift();','a[0]=undefined;'].entries())
      for(const [k,init] of ['ok','fail','(fail(),ok)'].entries())
        for(const parameter of [false,true]){
          const start='const a=['+source+',ok];'+edit
          const pattern='[f='+init+']'
          const body=start+(parameter?'const go=('+pattern+')=>f();go(a)':'const '+pattern+'=a;f()')
          const type='((()=>void)|undefined)[]'
          const typed=body.replace('const a=','const a:'+type+'=')
            .replace(pattern+')=>',pattern+':readonly '+type+')=>').replaceAll(/\b(fail|ok)\b/g,'Work.$1')
          cases.push(generated('slot'+i+j+k+Number(parameter),body,typed))
        }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('destructured write functions keep the selected operation',()=>{
  const cases=[]
  for(const [i,seed] of ['[ok]','[fail]','[ok,fail]','[fail,ok]'].entries())
    for(const [j,before] of ['a.reverse();','if(flag)a.pop();','a.shift();'].entries())
      for(const [k,pattern] of ['f','f=fail',',f=ok',',f=fail'].entries())
        for(const [m,guard] of ['','if(flag)','if(!flag)'].entries()){
          const write='const a='+seed+';'+before+'const ['+pattern+']=a;a.fill(ok);'+guard+'f?.(x,p)'
          const run=Function('fail','ok','flag','x','p',write+';return x.run()')
          const rejected=[false,true].map(flag=>run(Object.assign,x=>x,flag,{run:()=>0},{run:()=>1})).includes(1)
          cases.push(['writer'+i+j+k+m,'(x:Target,flag:boolean):void{const fail:Write=Object.assign;const ok:Write=Ops.local;const p={run:()=>1};'+write.replace('const a=','const a:Write[]=')+'}',rejected])
        }
  verify(cases,StaticDispatch.rule,[
    'class Target {run(){return 0}}',
    'interface Write {(x:object,y:object):object}',
    'class Ops {static local(x:object,y:object){return x}}',
  ])
})

test('rest arguments include every supplied callback and spread',()=>{
  const cases=[]
  for(const [i,args] of ['','ok','fail','ok,fail','fail,ok','...a','ok,...a','...a,fail'].entries())
    for(const [j,action] of ['xs[0]?.()','xs[1]?.()','xs.at(-1)?.()','xs.forEach(f=>f())','xs.shift();xs[0]?.()'].entries())
      for(const [k,edit] of ['','if(flag)a.pop();','a.reverse();'].entries()){
        temporal(cases,'args'+i+j+k,'const a=[fail,ok];'+edit+'const run=(...xs)=>{'+action+'};run('+args+')')
        cases.at(-1)[1]=cases.at(-1)[1].replace('...xs)','...xs:(()=>void)[])')
      }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('default callback parameters and rest patterns use actual array positions',()=>{
  const cases=[]
  for(const [i,start] of ['[ok]','[fail,ok]','[ok,fail]'].entries())
    for(const [j,change] of ['a.pop();','if(flag)a.shift();','a.reverse();'].entries())
      for(const [k,expr] of ['a[0]','a[1]','a.at(-1)','a.pop()','a.shift()'].entries())
        for(const [l,init] of ['fail','(fail(),ok)','ok'].entries())
          for(const [m,pattern] of ['f='+init,'...[f='+init+']'].entries()){
            temporal(cases,'position'+i+j+k+l+m,'const a='+start+';'+change+'const run=('+pattern+')=>f();run('+expr+')')
            if(m)cases.at(-1)[1]=cases.at(-1)[1].replace('])=>',']:((()=>void)|undefined)[])=>')
          }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})

test('conditional factory returns respect the invocation argument',()=>{
  const cases=[]
  for(const [i,arg] of ['true','false','flag','!flag'].entries())
    for(const [j,guard] of ['','if(flag)','if(!flag)'].entries())
      for(const [k,body] of [
        'if(x)return fail;return ok','if(!x)return ok;return fail',
        'return x?fail:ok','if(x){return ok}else{return fail}',
        'if(x)return [ok];return [fail]','return x?[fail]:[ok]',
      ].entries()){
        temporal(cases,'factory'+i+j+k,'const choose=(x)=>{'+body+'};'+guard+'choose('+arg+')'+(k>=4?'[0]?.()':'()'))
        cases.at(-1)[1]=cases.at(-1)[1].replace('(x)=>','(x:boolean)=>')
      }
  verify(cases,'static-oop/checked-exceptions',temporalTypes)
})
