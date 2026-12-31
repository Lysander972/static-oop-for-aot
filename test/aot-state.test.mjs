import {test} from 'node:test'
import assert from 'node:assert/strict'
import {verify, generated} from './aot-cases.mjs'

test('generated array lengths agree with executed dense and sparse writes', () => {
  const cases = []
  for(const [name,action] of [
    ['cut','a.splice(0,2)'],['tail','a.splice(-1,1)'],['insert','a.splice(1,0,5,6)'],
    ['append','a[a.length]=1'],['reduce','a.length=a.length-1'],['guard','while(a.length>1)a.pop()'],
    ['short','a.pop()'],['repeat','for(let i=0;i<2;i++)a.pop()'],['branch','if(flag)a.shift()'],
  ])for(let i=0;i<=5;i++){
    const body='const a=[1,2];'+action+';a['+i+']=4;'
    cases.push(generated(name+i,body+'return a',body))
  }
  for(const [name,op] of [['grow','a.length=a.length+2'],['same','a.length=a.length'],['double','a.length*=2']]){
    const body='const a=[1];'+op+';'
    cases.push(generated(name,body+'return a',body))
  }
  verify(cases,'static-oop/list-subscript',[])
})

test('generated operation pairs preserve callback positions and array bounds', () => {
  const changes = {
    append:'a.push(fail)', prepend:'a.unshift(fail)', pop:'a.pop()', shift:'a.shift()',
    remove:'a.splice(0,1)', replace:'a.splice(-1,1,ok)', insert:'a.splice(1,0,fail)',
    select:'if(flag)a[0]=fail', swap:'a.reverse()', reset:'a.length=0',
    fill:'a.fill(ok)', restore:'a[0]=ok',
  }
  const callbackCases = []
  const layoutCases = []
  for (const [left,first] of Object.entries(changes)) {
    for (const [right,last] of Object.entries(changes)) {
      const name=left+'_'+right
      const history='const a=[ok,fail];'+first+';'+last+';'
      const body=history+'a[0]?.()'
      const typed=body.replace('const a=', 'const a:(()=>void)[]=').replaceAll(/\b(fail|ok)\b/g,'Work.$1')
      callbackCases.push(generated(name,body,typed))
      for (const i of [1,2,3]) {
        const write=(history+'a['+i+']=ok;').replaceAll(/\bok\b/g,'0').replaceAll(/\bfail\b/g,'1')
        layoutCases.push(generated(name+'_'+i,write+'return a',write))
      }
    }
  }
  const errors=[]
  for (const check of [
    ()=>verify(callbackCases,'static-oop/checked-exceptions',[
      "import {CheckedException} from 'static-oop-for-aot'",
      'class Failure extends CheckedException {private readonly id=1}',
      'class Work {',
      'private constructor(){}',
      '/** @throws {Failure} */',
      'public static fail():void{throw new Failure()}',
      'public static ok():void{}',
      '}',
    ]),
    ()=>verify(layoutCases,'static-oop/list-subscript',[]),
  ]) {
    try { check() } catch(error) { errors.push(error.message) }
  }
  assert.deepEqual(errors,[])
})

test('correlated array writes agree with actual holes',()=>{
  const cases=[]
  const flags=Array.from({length:32},(_,i)=>'p'+i)
  cases.push(['independentConditions','('+flags.map(p=>p+':boolean').join(',')+'):void{'+flags.map((p,i)=>
    'const a'+i+':number[]=[];if('+p+')a'+i+'.push(1);if('+p+')a'+i+'[1]=3;').join('')+'}',false])
  for(const [i,setup] of ['const a=[];if(flag)a.push(1)','const a=[1,2];if(flag)a.pop()',
    'const a=flag?[]:[1]','const a=flag?[1,2]:[1]','const a=[];const other=!flag;if(other)a.push(1)'].entries())
    for(const [j,condition] of ['flag','!flag','true'].entries())
      for(const k of [0,1,2]){
        const body=setup+';if('+condition+')a['+k+']=4;'
        cases.push(generated('path'+i+j+k,body+'return a',body.replace('const a=', 'const a:number[]=')))
      }
  for(const [name,op] of [['double','a.length*2'],['reduce','a.length/2'],['same','a.length*1']]){
    const body='const a=[1,2];a.length='+op+';'
    cases.push(generated(name,body+'return a',body))
  }
  verify(cases,'static-oop/list-subscript',[])
})

test('computed indices and copied array lengths preserve dense writes',()=>{
  const cases=[]
  for(const [i,copy] of ['a.slice()','Array.from(a)','a.slice(1)','a.slice(0,-1)','a.concat([4])','[...a]','a.map(x=>x+1)'].entries())
    for(const [j,index] of ['0','1','1+1','3','2*2','(6-1)'].entries()){
      const body='const a=[1,2];const b='+copy+';b['+index+']=7;'
      cases.push(generated('copy'+i+'_'+j,body+'return b',body))
    }
  for (const [i,index] of ['1+1','0*4','2-3','2/2'].entries()) {
    const body='const a=[];a['+index+']=4;'
    cases.push(generated('empty'+i,body+'return a',body.replace('a=[]','a:number[]=[]')))
  }
  verify(cases,'static-oop/list-subscript',[])
})

test('returning data from callbacks preserves copied lengths and later writes',()=>{
  const cases=[]
  for(const [n,seed] of ['[]','[11]','[11,22]'].entries())
    for(const [j,expr] of ['a.splice(0,1)','a.concat([33]).slice(-2)','Array.from(a,x=>x+1)',
      'a.map(x=>x+1).reverse()','a.slice(1).concat(a.slice(0,1))'].entries())
      for(const [k,write] of ['0','1','2','3','1+2','b.length+1'].entries()){
        const body='const a='+seed+';const b='+expr+';b['+write+']=8;'
        cases.push(generated('data_'+n+'_'+j+'_'+k,body+'return b',body.replace('const a=','const a:number[]=')))
      }
  verify(cases,'static-oop/list-subscript',[])
})

test('length follows the original array through in-place operation results',()=>{
  const cases=[]
  for(const [i,source] of ['a.reverse()','a.fill(1)','a.copyWithin(0,1)','a.slice()','Array.from(a)'].entries())
    for(const [j,edit] of ['a.pop()','b.pop()','b.length=0','a.push(3)','b.push(3)'].entries())
      for(const receiver of ['a','b'])for(const index of [0,1,2,3]){
        const body='const a=[1,2];const b='+source+';'+edit+';'+receiver+'['+index+']=5;'
        cases.push(generated('aliasLength'+i+j+receiver+index,body+'return '+receiver,body))
      }
  verify(cases,'static-oop/list-subscript',[])
})

test('receiver aliases retain correct array length after edits and guarded mutations',()=>{
  const cases=[]
  for(const [i,copy] of ['a.slice(-2)','a.map(x=>x+1)','Array.from(a)','a.concat([])','a.reverse()','a.fill(0)'].entries())
    for(const [j,change] of ['b.push(1)','b.pop()','b.splice(0,1)','a.unshift(1)','a.shift()','a.length=1'].entries())
      for(const [k,guard] of ['if(flag)','if(!flag)',''].entries())
        for(const target of ['a','b'])for(const n of [1,2,3]){
          const body='const a=[1,2];const b='+copy+';if(flag)'+change+';'+guard+target+'['+n+']=7;'
          cases.push(generated('length'+i+j+k+target+n,body+'return '+target,body))
        }
  verify(cases,'static-oop/list-subscript',[])
})

test('post-iteration bounds follow executed array edits',()=>{
  const cases=[]
  for (const [i,history] of ['a.pop()','a.push(4)','a.shift()','a.splice(0,1)','a.length=0','a.unshift(1)'].entries())
    for (const [j,traverse] of [
      'a.forEach((v,i)=>{if(i===0)EDIT})',
      'a.some((v,i)=>{if(i===1)EDIT;return true})',
      'a.every((v,i)=>{if(i===1)EDIT;return true})',
      'let i=0;for(const v of a){if(i===0)EDIT;i++}',
    ].entries())
      for(const [n,seed] of ['[1]','[1,2]','[1,2,3]'].entries())for(const index of [0,1,2,3,4]){
        const body='const a='+seed+';'+traverse.replace('EDIT',history)+';a['+index+']=9;'
        cases.push(generated('after'+i+j+n+index,body+'return a',body))
      }
  verify(cases,'static-oop/list-subscript',[])
})

test('independent traces compare post-traversal length and alias writes',()=>{
  const cases=[]
  let state=677159
  const choose=options=>{
    state=(Math.imul(state,1664525)+1013904223)>>>0
    return options[Math.floor(state/4294967296*options.length)]
  }
  for(let n=0;n<512;n++){
    const seed=choose(['[1]','[1,2]','[1,2,3]','[1,2,3,4]'])
    const alias=choose(['a.reverse()','a.fill(2)','a','a.slice()','Array.from(a)'])
    const receiver=choose(['a','b'])
    const method=choose(['forEach','some','every','map','findIndex'])
    const edit=choose(['a.pop()','a.unshift(7)','b.shift()','a.splice(0,1)','b.push(1)','a.length=0'])
    const test=choose(['i===0','i===1','i>1','i===2','i<2'])
    const stop=choose(['true','false','i===0','i===1'])
    const target=choose(['a','b'])
    const slot=choose([0,1,2,3,4,5])
    const body='const a='+seed+';const b='+alias+';'+receiver+'.'+method+'((v,i)=>{if('+test+')'+edit+';return '+stop+'});'+target+'['+slot+']=1;'
    cases.push(generated('finalLength'+n,body+'return '+target,body))
  }
  verify(cases,'static-oop/list-subscript',[])
})
