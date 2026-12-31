import {test} from 'node:test'
import ts from 'typescript'
import {StaticDispatch} from 'static-oop-for-aot'
import {verify, generated} from './aot-cases.mjs'

test('generated method identity and explicit receiver matrix', () => {
  const cases = []
  const paths = [
    ['map','Map<string,T>','ReadonlyMap<string,T>'],
    ['set','Set<T>','ReadonlySet<T>'],
    ['mapKey','Map<T,number>','ReadonlyMap<T,number>'],
    ['nested','ReadonlyMap<string,readonly T[]>','ReadonlyMap<string,readonly T[]>'],
    ['factory','()=>T','()=>T'],
    ['construct','new()=>T','new()=>T'],
    ['returnedSet','()=>Set<T>','()=>ReadonlySet<T>'],
    ['promise','Promise<T>','Promise<T>'],
    ['holder','Holder<T>','Holder<T>'],
    ['recursive','Chain<T>','Chain<T>'],
    ['getter','Container<T>','Container<T>'],
    ['method','Reader<T>','Reader<T>'],
    ['deep','Map<string,Chain<T>>','ReadonlyMap<string,Chain<T>>'],
  ]
  for(const [name,from,to] of paths)
    for(const type of ['Slot','View','Runner'])
      cases.push([name+type,'(value:'+from.replace('T','A')+'): '+to.replace('T',type)+' {return value}',type==='Slot'])
  for(const op of ['bind','call','apply'])
    for(const [label,expr] of [['invalid','{}'],['same','a'],['sibling','new A()'],['derived','new B()']])
      cases.push([op+label,'(a:A):number{return a.run.'+op+'('+expr+(op==='apply'?',[]':'')+')'+(op==='bind'?'()':'')+'}',label==='invalid'])
  for(const [name,type] of [['opaque','object'],['method','Slot'],['safe','Data']])
    cases.push(['tuple'+name,'(args:readonly [A,'+type+']):void{Object.assign(...args)}',type!=='Data'])
  cases.push(['plain','(a:A):number{return a.run()}',false],
    ['borrow','(a:A):number{const other={read:a.run};return other.read()}',true],
    ['borrowStatic','():number{const other={value:5,read:Counter.read};return other.read()}',true],
    ['otherReceiver','(a:A):number{const f=a.evaluate.bind({value:5});return f()}',false],
    ['staticReceiver','():number{const f=Counter.read.bind({value:5});return f()}',false],
    ['unused','(v:Phantom<A>):Phantom<Slot>{return v}',false],
    ['argument','(fn:(item:Slot)=>void):(item:A)=>void{return fn}',true],
    ['safeArgument','(fn:(item:View)=>void):(item:A)=>void{return fn}',false],
    ['free','(a:A):number{return a.free.call(undefined)}',false],
    ['callback','(fn:()=>number):number{return fn.call({})}',false])
  verify(cases,StaticDispatch.rule,[
    'class A {private readonly n:number=1;public run():number{return this.n} public free(this:void):number{return 1} public data=2; public evaluate(this:Value):number{return this.value}}',
    'interface Value {readonly value:number} class Counter {private constructor(){} static value=1;static read(this:Value):number{return this.value}}',
    'class B extends A {private readonly x:number=2;public override run():number{return this.x}}',
    'interface Data {data:number} interface Runner {run():number} interface Slot {run:()=>number} interface View {readonly run:()=>number}',
    'interface Chain<T>{readonly value:T;readonly next:Chain<T>} interface Container<T>{get value():T}',
    'interface Reader<T>{read():T} interface Phantom<T>{readonly name:string} interface Holder<T>{readonly value:T}',
  ])
})

test('typed aliases preserve the original builtin identity', () => {
  const cases = []
  for(const [kind,source] of [
    ['plain','const put:Write=Object.assign'],
    ['nested','const copy:Write=Object.assign;const put:Write=copy'],
    ['destructured','const {assign:put}: {readonly assign:Write}=Object'],
    ['bound','const put:Write=Object.assign.bind(Object)'],
    ['forward','const put:Write=Local.identity(Object.assign)'],
    ['safeForward','const put:Write=Local.identity(Local.assign)'],
    ['index','const xs:readonly [Write]=[Object.assign];const put:Write=xs[0]'],
    ['sameName','const put:Write=Local.assign'],
  ])for(const [mode,call] of [
    ['direct','put(a,p)'],['indirect','put.call(Object,a,p)'],['apply','put.apply(Object,[a,p])']
  ])for(const [patch,field] of [['bad','run:()=>7'],['safe','data:7']]){
    cases.push([kind+mode+patch,'(a:A):void{'+source+';const p={'+field+'};'+call+'}',
      !['sameName','safeForward'].includes(kind)&&patch==='bad'])
  }
  cases.push(['stored','(a:A):void{const xs:readonly Write[]=[Object.assign];for(const put of xs)put(a,{run:()=>8})}',true],
    ['safeStored','(a:A):void{const xs:readonly Write[]=[Local.assign];for(const put of xs)put(a,{run:()=>8})}',false])
  verify(cases,StaticDispatch.rule,[
    'class A {private readonly n=1;run(){return this.n} data=1}',
    'interface Write {(target:object,source:object):object}',
    'class Local {static identity(fn:Write):Write{return fn} static assign(a:object,b:object){return a}}',
  ])
})

test('forwarded bulk writes respect the actual operation and target',()=>{
  const cases=[]
  for (const [mode,invoke] of [
    ['parameter','Ops.invoke(F,a,p)'],
    ['nested','Ops.forward(F,a,p)'],
    ['property','const ops:Bag={put:F};ops.put(a,p)'],
    ['renamed','let put:Write=Ops.local;put=F;put(a,p)'],
    ['fieldAlias','const ops:Bag={put:F};const put:Write=ops.put;put(a,p)'],
    ['mutableBranch','let put:Write=Ops.local;if(flag)put=F;put(a,p)'],
    ['overwrite','let put:Write=F;put=Ops.local;put(a,p)'],
  ])for(const [source,fn] of [['builtin','Object.assign'],['local','Ops.local']])
    for(const [operation,patch] of [['method','run:()=>9'],['field','score:3']]){
      const body=invoke.replaceAll(/\bF\b/g,fn)
      cases.push([mode+source+operation,'(a:A,flag:boolean):void{const p={'+patch+'};'+body+'}',
        source==='builtin'&&operation==='method'&&mode!=='overwrite'])
    }
  verify(cases,StaticDispatch.rule,[
    'interface Write {(a:object,b:object):object} interface Bag {readonly put:Write}',
    'class A {score=1;run(){return this.score}}',
    'class Ops {static local(a:object,b:object){return a} static invoke(fn:Write,a:A,p:object){fn(a,p)} static forward(fn:Write,a:A,p:object){Ops.invoke(fn,a,p)}}',
  ])
})

test('indirect forwarding through wrappers preserves safe writes and rejects method writes',()=>{
  const cases=[]
  for(const [name,invoke] of [
    ['direct','fn(a,p)'],['call','fn.call(Object,a,p)'],['apply','fn.apply(Object,[a,p])'],
    ['alias','const run:Write=fn;run(a,p)'],['bound','fn.bind(Object,a,p)()'],
  ])for(const [key,value] of [['read','()=>9'],['data','2']])for(const [origin,fn] of [['builtin','Object.assign'],['local','Local.assign']]){
    for(const [mode,annotation] of [['typed',':(fn:Write,p:object)=>void'],['inferred','']]){
      const method='(a:A):void{const update'+annotation+'=(fn:Write,p:object):void=>{'+invoke+'};update('+fn+',{'+key+':'+value+'})}'
      cases.push([mode+name+key+origin,method,key==='read'&&origin==='builtin'])
    }
  }
  verify(cases,StaticDispatch.rule,[
    'class A {data=1;read(){return this.data}}',
    'interface Write {(a:object,b:object):object}',
    'class Local {static assign(a:object,b:object){return a}}',
  ])
})

test('cross-file operations preserve callable provenance and actual receivers',()=>{
  const cases=[]
  const types=[
    'export interface Write {(target:object,source:object):object}',
    'export interface Bag {readonly put:Write}',
    'export class Target {score=0;read(){return this.score}}',
    'export class Ops {',
    'static local(target:object, source:object) {return target===source ? source : target}',
    'static direct(put:Write,target:Target,patch:object){put(target,patch)}',
    'static object(bag:Bag,target:Target,patch:object){bag.put(target,patch)}',
    'static unpack({put}:Bag,target:Target,patch:object){put(target,patch)}',
    'static alias(bag:Bag,target:Target,patch:object){const {put:write}=bag;write(target,patch)}',
    'static nested(bag:Bag,target:Target,patch:object){Ops.direct(bag.put,target,patch)}',
    'static invoke(put:Write,target:Target,patch:object){const write=()=>put(target,patch);write()}',
    'static save(put:Write,target:Target,patch:object){return ()=>put(target,patch)}',
    'static delayed(put:Write,target:Target,patch:object){return Ops.save(put,target,patch)}',
    'static guarded(put:Write,target:Target,patch:object,enabled:boolean){if(enabled)put(target,patch)}',
    '}',
  ]
  for(const method of ['direct','object','unpack','alias','nested','invoke','save','delayed','guarded'])
    for(const [mode,input] of [['native','Object.assign'],['other','Ops.local']])
      for(const [action,patch] of [['change','{read:()=>77}'],['data','{score:8}']]){
        const arg=['object','unpack','alias','nested'].includes(method)?'{put:'+input+'}':input
        const uses=method==='save'||method==='delayed' ? [['store',''],['run','()']] :
          method==='guarded' ? [['off',',false'],['on',',true']] : [['direct','']]
        for(const [kind,end] of uses) {
          const call='Ops.'+method+'('+arg+',a,'+patch+(method==='guarded'?end:'')+')'+(kind==='run'?end:'')
          cases.push([method+mode+action+kind,'(a:Target):void{'+call+'}',
            mode==='native'&&action==='change'&&kind!=='store'&&kind!=='off'])
        }
      }
  verify(cases,StaticDispatch.rule,["import {Target,Ops} from './aot-sources.js'"],types)
})

test('calling a stored writer preserves its target, arguments and invocation point',()=>{
  const cases=[]
  for (const [mode,op] of [
    ['closure','const invoke=()=>fn(a,p);invoke()'],
    ['parameter','const invoke=(write:Write)=>write(a,p);invoke(fn)'],
    ['guard','if(!enabled)return;fn(a,p)'],
    ['negated','if(!enabled)fn(a,p)'],
    ['logical','enabled&&fn(a,p)'],
    ['conditional','enabled?fn(a,p):void 0'],
    ['saved','const invoke=()=>fn(a,p);void invoke'],
  ])for(const enabled of [false,true])for(const native of [false,true])for(const change of [false,true]){
    const enabledAtCall = mode==='negated'?!enabled:['guard','logical','conditional'].includes(mode)?enabled:mode!=='saved'
    const body='(a:A):void{const apply=(fn:Write,p:object,enabled:boolean)=>{'+op+'};apply('+
      (native?'Object.assign':'Local.assign')+','+(change?'{read:()=>9}':'{score:2}')+','+enabled+')}'
    cases.push([mode+enabled+native+change,body,enabledAtCall&&native&&change])
  }
  verify(cases,StaticDispatch.rule,[
    'class A {score=1;read(){return this.score}}',
    'interface Write {(a:object,b:object):object}',
    'class Local {static assign(a:object,b:object){return a}}',
  ])
})

test('indirect writers run only when selected and invoked',()=>{
  const cases=[]
  for(const [i,invoke] of [
    'const f=()=>Ops.apply(put,a);void f',
    'const f=()=>Ops.apply(put,a);f()',
    'const f=Ops.save(put,a);[f].forEach(x=>x())',
    'const m=new Map<string,Write>();m.set("x",put);m.get("x")?.(a,{run:()=>9})',
    'const m=new Map<string,Write>();m.set("x",put);m.get("y")?.(a,{run:()=>9})',
    'const m=new Map<string,Write>();m.set("x",put);m.set("x",Ops.local);m.get("x")?.(a,{run:()=>9})',
    'let edit:Write=Ops.local;if(flag)edit=put;if(!flag)edit(a,{run:()=>9})',
    'let edit:Write=Ops.local;if(flag)edit=put;if(flag)edit(a,{run:()=>9})',
  ].entries()) for(const [name,fn] of [['native','Object.assign'],['other','Ops.local']]){
    cases.push(['writer'+i+name,'(a:A,flag:boolean):void{const put:Write='+fn+';'+invoke+'}',name==='native'&&[1,2,3,7].includes(i)])
  }
  verify(cases,StaticDispatch.rule,[
    'interface Write {(x:object,y:object):object}',
    'class A {run(){return 1}}',
    'class Ops { static apply(put:Write,a:A){put(a,{run:()=>9})} static save(put:Write,a:A){return ()=>put(a,{run:()=>9})} static local(x:object,y:object){return x} }',
  ])
})

test('stored operations distinguish origin, storage, invocation and replacement',()=>{
  const cases=[]
  for(const [i,action] of [
    'const m=new Map<string,Write>([["x",put]]);m.get("x")?.(a,p)',
    'const m=new Map<string,Write>();m.set("x",put);m.delete("x");m.get("x")?.(a,p)',
    'const m=new Map<string,Write>();m.set("x",put);const f=m.get("x");m.clear();f?.(a,p)',
    'const m=new Map<string,Write>();m.set("x",put);for(const f of m.values())f(a,p)',
    'const m=new Map<string,Write>();m.set("x",put);for(const [k,f] of m)if(k==="x")f(a,p)',
    'const m=new Map<string,Write>();m.set("x",put);m.forEach(f=>f(a,p))',
    'const xs:Write[]=[];xs.push(put);xs.forEach(f=>f(a,p))',
    'const xs:Write[]=[put];xs.pop();xs.forEach(f=>f(a,p))',
    'const xs:Write[]=[put];xs[0]=Ops.local;for(const f of xs)f(a,p)',
    'const xs:Write[]=[Ops.local];xs[0]=put;for(const f of xs)f(a,p)',
    'const xs:Write[]=[put];xs[0]?.(a,p)',
    'const xs:Write[]=[put];xs.pop()?.(a,p)',
    'const f=()=>Ops.apply(put,a,p);const copy=f;void copy',
    'const f=()=>Ops.apply(put,a,p);const copy=f;copy()',
    'const f=Ops.save(put,a,p);[f].forEach(x=>{void x})',
    'const f=Ops.save(put,a,p);[f].forEach(x=>x())',
  ].entries()) for (const [kind,writer] of [['builtin','Object.assign'],['control','Ops.local']])
    for(const [name,patch] of [['method','{run:()=>9}'],['field','{score:9}']]){
      const body='const put:Write='+writer+';const p='+patch+';'+action
      const js=ts.transpileModule('function exercise(a:any,Ops:any){'+body+';return a.run()}',{
        compilerOptions:{target:ts.ScriptTarget.ES2023}}).outputText
      const execute=Function(js+';return exercise')()
      const ops={local:(a,p)=>a,apply:(f,a,p)=>f(a,p),save:(f,a,p)=>()=>f(a,p)}
      const value=execute({run:()=>1,score:0},ops)
      cases.push(['store'+i+kind+name,'(a:A):void{'+body+'}',value===9])
    }
  verify(cases,StaticDispatch.rule,[
    'interface Write {(x:object,y:object):object}',
    'class A {score=0;run(){return 1}}',
    'class Ops { static apply(put:Write,a:A,p:object){put(a,p)} static save(put:Write,a:A,p:object){return ()=>put(a,p)} static local(x:object,y:object){return x} }',
  ])
})

test('writer history follows actual array positions and boolean guards',()=>{
  const cases=[]
  for(const [i,setup] of ['[put,local]','[local,put]','[put,put]','[local,local]'].entries())
    for(const [j,edit] of ['a.reverse()','a.fill(local,0,1)','a.copyWithin(0,1)','a.shift()','a.pop()','a.length=0',
      'if(flag)a[0]=local','if(flag)a[0]=put','a.splice(0,1,local)'].entries())
      for(const [k,read] of ['a[0]?.(target,patch)','a[1]?.(target,patch)','a.at(-1)?.(target,patch)',
        'if(!flag)a[0]?.(target,patch)','a.forEach(f=>f(target,patch))'].entries()){
        const body='const a='+setup+';'+edit+';'+read
        const execute=Function('flag','put','local','target','patch',body+';return target.run()')
        const results=[false,true].map(flag=>execute(flag,Object.assign,x=>x,{run:()=>0},{run:()=>9}))
        const typed='const put:Write=Object.assign;const local:Write=Ops.local;const patch={run:()=>9};'+body.replace('const a=', 'const a:Write[]=')
        cases.push(['writeStep'+i+j+k,'(flag:boolean,target:A):void{'+typed+'}',results.includes(9)])
      }
  verify(cases,StaticDispatch.rule,[
    'interface Write {(x:object,y:object):object}',
    'class A {run(){return 0}} class Ops {static local(x:object,y:object){return x}}',
  ])
})

test('independent array and writer aliases agree after chained edits',()=>{
  const cases=[]
  let state=76311
  const pick=items=>{
    state=(Math.imul(state,22695477)+1)>>>0
    return items[Math.floor(state/4294967296*items.length)]
  }
  const edits=['a.push(put)','a.push(local)','a.unshift(put)','a.pop()','a.shift()','a.splice(-2,1,local)','a.reverse()','a.copyWithin(0,1)','a.fill(local,0,1)','a.length=0']
  for (let n=0;n<256;n++) {
    const history=Array.from({length:pick([3,4,5,6,7])},()=>pick(edits)).join(';')
    const body='const a=[put,local];'+history+';'+pick(['a[0]?.(item,patch)','a.at(-1)?.(item,patch)','for(const f of a)f(item,patch)','a.forEach(f=>f(item,patch))'])
    const execute=Function('put','local','item','patch',body+';return item.run()')
    const changed=execute(Object.assign,x=>x,{run:()=>0},{run:()=>9})===9
    cases.push(['writeHistory'+n,'(item:A):void{const put:Write=Object.assign;const local:Write=Ops.local;const patch={run:()=>9};'+body.replace('const a=','const a:Write[]=')+'}',changed])
  }
  verify(cases,StaticDispatch.rule,[
    'interface Write {(x:object,y:object):object}',
    'class A {run(){return 0}} class Ops {static local(x:object,y:object){return x}}',
  ])
})

test('independent writer choices through equivalent references and copies',()=>{
  const cases=[]
  for(const [i,start] of ['[put,local]','[local,put]','[put,put]','[local,local]'].entries())
    for(const [j,change] of ['a.reverse()','a.shift()','a.pop()','a.copyWithin(1,0)','a.fill(local,1)','a.splice(1,1,put)'].entries())
      for(const [k,invoke] of ['a.at(0)?.(item,p)','a[1]?.(item,p)','a.at(-1)?.(item,p)','for(const f of a)f(item,p)'].entries())
        for(const [l,patch] of ['{score:10}','{run:()=>11}'].entries()){
          const body='const a='+start+';'+change+';'+invoke
          const execute=Function('put','local','item','p',body+';return item.run()')
          const actual=execute(Object.assign,x=>x,{run:()=>0,score:0},l?{run:()=>11}:{score:10})
          cases.push(['storeChoice'+i+j+k+l,'(item:A):void{const put:Write=Object.assign;const local:Write=Ops.local;const p='+patch+';'+body.replace('const a=','const a:Write[]=')+'}',actual===11])
        }
  verify(cases,StaticDispatch.rule,[
    'interface Write {(x:object,y:object):object}',
    'class A {score=0;run(){return 0}} class Ops {static local(x:object,y:object){return x}}',
  ])
})

test('independent mixed writes through collection storage and guard history',()=>{
  const cases=[]
  for(const [i,setup] of ['const a=[local,put]','const a=[put,local]','const a=[put,put]','const a=[local,local]'].entries())
    for(const [j,mutate] of ['a.reverse();a.shift()','a.pop();a.push(local)','a.splice(0,1,put);a.reverse()',
      'a.unshift(local);a.copyWithin(0,1)','a.fill(local,1);a.reverse()','a.splice(0,1);a.push(put)'].entries())
      for(const [k,read] of ['a.at(-1)?.(target,p)','a[0]?.(target,p)','for(const fn of a)fn(target,p)','a.forEach(fn=>fn(target,p))'].entries())
        for(const [l,value] of ['{n:3}','{read:()=>5}'].entries()){
          const body=setup+';'+mutate+';'+read
          const run=Function('put','local','target','p',body+';return target.read()')
          const result=run(Object.assign,x=>x,{n:1,read:()=>1},l?{read:()=>5}:{n:3})
          const typed='const put:Write=Object.assign;const local:Write=Ops.local;const p='+value+';'+body.replace('const a=','const a:Write[]=')
          cases.push(['stored'+i+j+k+l,'(target:Target):void{'+typed+'}',result===5])
        }
  verify(cases,StaticDispatch.rule,[
    'interface Write {(x:object,y:object):object}',
    'class Target {n=1;read(){return this.n}} class Ops {static local(x:object,y:object){return x}}',
  ])
})

test('independent cross-module invocation choices preserve the target contract',()=>{
  const cases=[]
  const fixture=[
    'export interface Write {(a:object,b:object):object}',
    'export interface Bag {readonly op:Write}',
    'export class Target {amount=1; read(){return this.amount}}',
    'export class Ops {',
    'static other(a:object,b:object){return a===b?b:a}',
    'static dispatch({op}:Bag,item:Target,p:object,enabled:boolean){if(!enabled)return;op(item,p)}',
    'static call(op:Write,item:Target,p:object,enabled:boolean){if(enabled)op.call(Object,item,p)}',
    'static apply(op:Write,item:Target,p:object,enabled:boolean){if(enabled)op.apply(Object,[item,p])}',
    'static defer(op:Write,item:Target,p:object){return ()=>op(item,p)}',
    '}',
  ]
  for(const op of ['Object.assign','Ops.other'])for(const enabled of [true,false])
    for(const mode of ['dispatch','call','apply','defer'])for(const key of ['read','amount'])
      for(const alias of [true,false]){
        const write=alias?'via':op
        const input=mode==='dispatch'?'{op:'+write+'}':write
        const patch=key==='read'?'{read:()=>9}':'{amount:3}'
        const effect=mode==='defer'?(enabled?'()':''):''
        const suffix=mode==='defer'?'':','+enabled
        const body='(a:Target):void{'+(alias?'const via:Write='+op+';':'')+'Ops.'+mode+'('+input+',a,'+patch+suffix+')'+effect+'}'
        cases.push([mode+key+alias+enabled+op.split('.')[0],body,op==='Object.assign'&&key==='read'&&enabled])
      }
  verify(cases,StaticDispatch.rule,["import {Target,Ops,type Write} from './aot-sources.js'"],fixture)
})
