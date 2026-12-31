import {test} from 'node:test'
import {verify} from './aot-cases.mjs'

test('generated array reads converge immediately',()=>{
  let seed=0x51c0e7
  const pick=a=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return a[Math.floor(seed*a.length/4294967296)]}
  const cases=[]
  const accepted=[
    ['boxedIndex','(list:readonly number[]):number{return Option.fromUndefined(list[0]).getOr(0)}'],
    ['boxedAt','(list:readonly number[]):number{return Option.fromUndefined(list.at(0)).getOr(0)}'],
    ['boxedFind','(list:readonly number[]):number{return Option.fromUndefined(list.find((n:number):boolean=>n>0)).getOr(0)}'],
    ['boxedFindLast','(list:readonly number[]):number{return Option.fromUndefined(list.findLast((n:number):boolean=>n>0)).getOr(0)}'],
    ['boxedPop','(list:number[]):number{return Option.fromUndefined(list.pop()).getOr(0)}'],
    ['boxedShift','(list:number[]):number{return Option.fromUndefined(list.shift()).getOr(0)}'],
    ['tupleIndex','(pair:readonly [number,number]):number{return pair[0]}'],
    ['iterate','(list:readonly number[]):number{let n:number=0;for(const item of list)n=n+item;return n}'],
    ['write','(list:number[]):number{list[0]=1;return list.length}'],
    ['unusedIndex','(list:readonly number[]):void{list[0]}'],
    ['unusedPop','(list:number[]):void{list.pop()}'],
    ['unusedAt','(list:readonly number[]):void{list.at(0)}'],
    ['closed','(list:readonly number[]):number{return Items.read(list,0)}'],
    ['boxedGet','(table:ReadonlyMap<string,number>):number{return Option.fromUndefined(table.get("a")).getOr(0)}'],
    ['boxedWeakGet','(table:WeakMap<object,number>,key:object):number{return Option.fromUndefined(table.get(key)).getOr(0)}'],
    ['unusedGet','(table:ReadonlyMap<string,number>):void{table.get("a")}'],
    ['closedGet','(table:ReadonlyMap<string,number>):number{return Items.entry(table,"a")}'],
    ['boxedChain','(list:readonly Item[]):number{return Option.fromUndefined(list[0]).mapOr(0,(item:Item):number=>item.id)}'],
    ['boxedHold','(list:readonly number[]):number{const item:Option<number>=Option.fromUndefined(list[0]);return item.getOr(0)}'],
    ['boxedArg','(list:readonly number[]):number{return Items.take(Option.fromUndefined(list[0]))}'],
    ['boxedAssign','(list:readonly number[]):number{let n:Option<number>=Option.None();n=Option.fromUndefined(list[0]);return n.getOr(0)}'],
    ['literalIdle','(flag:boolean):void{flag?1:undefined}'],
  ]
  for(const [name,method] of accepted) cases.push([name,method,false])
  const rejected=[
    ['bareIndex','(list:readonly number[]):boolean{return list[0]===1}'],
    ['bareAt','(list:readonly number[]):boolean{return list.at(0)===1}'],
    ['bareFind','(list:readonly number[]):boolean{return list.find((n:number):boolean=>n>0)===1}'],
    ['bareFindLast','(list:readonly number[]):boolean{return list.findLast((n:number):boolean=>n>0)===1}'],
    ['barePop','(list:number[]):boolean{return list.pop()===1}'],
    ['bareShift','(list:number[]):boolean{return list.shift()===1}'],
    ['bareBind','(list:readonly number[]):boolean{const item=list[0];return item===1}'],
    ['optional','(list:readonly (()=>void)[]):void{list[0]?.()}'],
    ['fallback','(list:readonly number[]):number{return list[0]??0}'],
    ['destructure','(list:readonly number[]):boolean{const [item]=list;return item===1}'],
    ['bareGet','(table:ReadonlyMap<string,number>):boolean{return table.get("a")===1}'],
    ['optionalGet','(table:ReadonlyMap<string,()=>void>):void{table.get("a")?.()}'],
    ['fallbackGet','(table:ReadonlyMap<string,number>):number{return table.get("a")??0}'],
    ['bindGet','(table:ReadonlyMap<string,number>):boolean{const item=table.get("a");return item===1}'],
    ['bareWeakGet','(table:WeakMap<object,number>,key:object):boolean{return table.get(key)===1}'],
    ['bareChain','(list:readonly Item[]):number{return Option.fromUndefined(list[0]?.id).getOr(0)}'],
    ['bareHold','(list:readonly number[]):number{const item=list[0];return Option.fromUndefined(item).getOr(0)}'],
    ['bareArg','(list:readonly number[]):number{return Items.take(list[0])}'],
    ['bareTernary','(flag:boolean):boolean{return (flag?1:undefined)===1}'],
    ['unusedChain','(list:readonly Item[]):void{list[0]?.id}'],
  ]
  for(const [name,method] of rejected) cases.push([name,method,true])
  const forms=[
    ['index','list[0]'],
    ['at','list.at(0)'],
    ['find','list.find((n:number):boolean=>n>0)'],
    ['findLast','list.findLast((n:number):boolean=>n>0)'],
    ['pop','list.pop()'],
    ['shift','list.shift()'],
  ]
  for(let i=0;i<192;i++){
    const [kind,expr]=pick(forms)
    const boxed=pick([true,false])
    const unused=pick([true,false])
    const mutable=kind==='pop'||kind==='shift'
    const type=mutable?'number[]':'readonly number[]'
    const method=unused
      ?'(list:'+type+'):void{'+expr+'}'
      :boxed
        ?'(list:'+type+'):number{return Option.fromUndefined('+expr+').getOr(0)}'
        :'(list:'+type+'):boolean{return '+expr+'===1}'
    cases.push(['mix'+i+kind+(unused?'Idle':boxed?'Box':'Bare'),method,!unused&&!boxed])
  }
  const dictionaries=[
    ['map','Map<string,number>','table.get("a")'],
    ['readonly','ReadonlyMap<string,number>','table.get("a")'],
    ['weak','WeakMap<object,number>','table.get(key)'],
  ]
  for(let i=0;i<96;i++){
    const [kind,type,expr]=pick(dictionaries)
    const boxed=pick([true,false])
    const unused=pick([true,false])
    const key=kind==='weak'?',key:object':''
    const method=unused
      ?'(table:'+type+key+'):void{'+expr+'}'
      :boxed
        ?'(table:'+type+key+'):number{return Option.fromUndefined('+expr+').getOr(0)}'
        :'(table:'+type+key+'):boolean{return '+expr+'===1}'
    cases.push(['dict'+i+kind+(unused?'Idle':boxed?'Box':'Bare'),method,!unused&&!boxed])
  }
  verify(cases,'static-oop/read-convergence',[
    "import {Option} from '@bloodyowl/boxed'",
    'interface Item {readonly id:number}',
    'class Items {private constructor(){} public static read(list:readonly number[],index:number):number{return Option.fromUndefined(list[index]).getOr(0)} public static entry(table:ReadonlyMap<string,number>,key:string):number{return Option.fromUndefined(table.get(key)).getOr(0)} public static take<T>(value:T):number{return 0}}',
  ],undefined,false,false)
})
