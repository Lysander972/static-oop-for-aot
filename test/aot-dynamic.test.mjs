import {test} from 'node:test'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import ts from 'typescript'
import {Linter} from 'eslint'
import {staticOop} from 'static-oop-for-aot'
import {verify} from './aot-cases.mjs'

test('generated named access and JS object reflection',()=>{
  let seed=0x6d2a91
  const pick=a=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return a[Math.floor(seed*a.length/4294967296)]}
  const reflect=[]
  const accepted=[
    ['itemId','(item:Item):number{return item.id}'],
    ['itemName','(item:Item):string{return item.name}'],
    ['mapHas','(table:ReadonlyMap<string,number>,key:string):boolean{return table.has(key)}'],
    ['listAt','(list:readonly number[]):number{return Option.fromUndefined(list[0]).getOr(0)}'],
    ['itemDot','(item:Item):number{return item.id}'],
    ['objectAssign','(cell:Cell):void{Object.assign(cell,{score:3})}'],
    ['objectIs','(item:Item):boolean{return Object.is(item.id,1)}'],
  ]
  for(const [name,method] of accepted) reflect.push([name,method,false])

  const readers=[
    ['keys','keys','(item:Item):number{return CALL(item).length}'],
    ['values','values','(item:Item):number{return CALL(item).length}'],
    ['entries','entries','(item:Item):number{return CALL(item).length}'],
    ['hasOwn','hasOwn','(item:Item):boolean{return CALL(item,"id")}'],
    ['names','getOwnPropertyNames','(item:Item):number{return CALL(item).length}'],
    ['descriptor','getOwnPropertyDescriptor','(item:Item):boolean{return CALL(item,"id")===undefined}'],
    ['descriptors','getOwnPropertyDescriptors','(item:Item):boolean{return CALL(item).id===undefined}'],
    ['symbols','getOwnPropertySymbols','(item:Item):number{return CALL(item).length}'],
    ['freeze','freeze','(item:Item):number{CALL(item);return item.id}'],
    ['seal','seal','(item:Item):number{CALL(item);return item.id}'],
    ['prevent','preventExtensions','(item:Item):number{CALL(item);return item.id}'],
    ['frozen','isFrozen','(item:Item):boolean{return CALL(item)}'],
    ['sealed','isSealed','(item:Item):boolean{return CALL(item)}'],
    ['extensible','isExtensible','(item:Item):boolean{return CALL(item)}'],
    ['group','groupBy','(item:Item):number{CALL([item],(row:Item):string=>row.name);return item.id}'],
  ]
  const hosts=[
    ['direct',(op,body)=>body.replace('CALL','Object.'+op)],
    ['alias',(op,body)=>'const api:ObjectConstructor=Object;'+body.replace('CALL','api.'+op)],
    ['global',(op,body)=>body.replace('CALL','globalThis.Object.'+op)],
    ['taken',(op,body)=>'const '+op+':typeof Object.'+op+'=Object.'+op+';'+body.replace('CALL',op)],
    ['picked',(op,body)=>'const {'+op+'}=Object;'+body.replace('CALL',op)],
  ]
  for(const [host,bind] of hosts)for(const [kind,op,method] of readers){
    const open=method.indexOf('{')
    reflect.push([host+kind,method.slice(0,open+1)+bind(op,method.slice(open+1,-1))+'}',true])
  }

  const probes=[
    ['index','(table:Record<string,number>,key:string):number{return table[key]??0}',true],
    ['literal','(table:Record<string,number>):number{return table["score"]??0}',true],
    ['bagIndex','(bag:Bag,key:string):number{return bag[key]??0}',true],
    ['memberIn','(item:Item):boolean{return "id" in item}',true],
    ['own','(item:Item):boolean{return item.hasOwnProperty("id")}',true],
    ['walk','(item:Item):number{let n:number=0;for(const field in item){n=n+field.length}return n}',true],
    ['fromEntries','(pairs:readonly (readonly [string,number])[]):ReadonlyMap<string,number>{Object.fromEntries(pairs);return new Map(pairs)}',true],
    ['fromAlias','(pairs:readonly (readonly [string,number])[]):ReadonlyMap<string,number>{const api:ObjectConstructor=Object;Object.fromEntries(pairs);return new Map(pairs)}',true],
    ['fromTaken','(pairs:readonly (readonly [string,number])[]):ReadonlyMap<string,number>{const fromEntries:typeof Object.fromEntries=Object.fromEntries;fromEntries(pairs);return new Map(pairs)}',true],
    ['objectCall','(item:Item):number{Object(item);return item.id}',true],
    ['objectNew','(item:Item):number{new Object(item);return item.id}',true],
    ['objectCallAlias','(item:Item):number{const api:ObjectConstructor=Object;api(item);return item.id}',true],
    ['objectNewGlobal','(item:Item):number{new globalThis.Object();return item.id}',true],
  ]
  for(const [name,method,reject] of probes) reflect.push([name,method,reject])

  for(let i=0;i<256;i++){
    const [,bind]=pick(hosts)
    const [,op,method]=pick(readers)
    const open=method.indexOf('{')
    const inner=bind(op,method.slice(open+1,-1)).replace(/return /,'')
    const guarded=pick([true,false])?inner:'if(flag){'+inner+'}'
    reflect.push(['mixR'+i,'(item:Item,flag:boolean):number{'+guarded+';return item.id}',true])
  }
  for(let i=0;i<128;i++){
    const [name,probe,reject]=pick(probes)
    const open=probe.indexOf('{')
    const close=probe.lastIndexOf('):')
    const result=probe.slice(close+2,open)
    const inner=probe.slice(open+1,-1)
    const fallback=result==='boolean'?'false':result.startsWith('ReadonlyMap<')?'new Map()':'0'
    const guarded=pick([true,false])?inner:'if(flag){'+inner.replace(/return /,'')+';return '+fallback+'}return '+fallback
    reflect.push(['mixP'+i+name,probe.slice(0,open).replace('):',',flag:boolean):')+'{'+guarded+'}',reject])
  }
  verify(reflect,'static-oop/no-reflection',[
    "import {Option} from 'static-oop-for-aot'",
    'interface Item {readonly id:number; readonly name:string}',
    'interface Bag {readonly [field:string]:number}',
    'class Cell {private points:number=0; public set score(n:number){this.points=n} public read():number{return this.points}}',
  ],undefined,false,false)
})

test('generated dictionary key and value contracts',()=>{
  const dictionaries=[]
  const opaque=new Set(['any','unknown','object'])
  const containers=[
    ['Record','Record','Record'],
    ['Map','ReadonlyMap','Map'],
    ['ReadonlyMap','ReadonlyMap','ReadonlyMap'],
    ['WeakMap','WeakMap','WeakMap'],
  ]
  const values=['number','Item','any','unknown','object','Record<string,number>','ReadonlyMap<string,number>']
  for(const [label,input,container] of containers)for(const key of container.includes('Weak')?['Item']:container==='Record'?['string','number']:['string','number','Item'])for(const value of values){
    const nested=value.startsWith('Record<')||value.startsWith('ReadonlyMap<')
    const reject=label==='Record'||opaque.has(key)||opaque.has(value)||nested
    dictionaries.push([
      label+key+value.replace(/[^A-Za-z]/g,''),
      '(table:'+input+'<'+key+','+value+'>):number{return 0}',
      reject,
    ])
  }
  verify(dictionaries,'static-oop/typed-dictionary',[
    'interface Item {readonly id:number; readonly name:string}',
  ],undefined,false,false)
  const indexes=[]
  for(const value of ['number','Item','any','unknown','object'])
    indexes.push(['Index'+value.replace(/[^A-Za-z]/g,''),'interface Index'+value+' {readonly [field:string]:'+value+'}',true])
  const file=resolve('test/sample.ts')
  const lines=['interface Item {readonly id:number; readonly name:string}',...indexes.map(([,text])=>text),'export class Examples {private constructor(){}}']
  const text=lines.join('\n')
  const options={module:ts.ModuleKind.NodeNext,target:ts.ScriptTarget.ES2023,lib:['lib.es2024.d.ts'],strict:true,noUncheckedIndexedAccess:true,exactOptionalPropertyTypes:true,types:[],noEmit:true}
  const host=ts.createCompilerHost(options)
  const load=host.getSourceFile
  host.getSourceFile=(name,...args)=>resolve(name)===file?ts.createSourceFile(file,text,options.target,true):load(name,...args)
  const program=ts.createProgram([file],options,host)
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d=>d.messageText),[])
  const found=new Set(new Linter().verify(text,staticOop({rules:'all',parserOptions:{programs:[program]}}),file).filter(m=>m.ruleId==='static-oop/typed-dictionary').map(m=>m.line))
  const missing=indexes.filter(([, ,reject],i)=>reject&&!found.has(i+2)).map(([name])=>name)
  const unexpected=indexes.filter(([, ,reject],i)=>!reject&&found.has(i+2)).map(([name])=>name)
  assert.deepEqual({missing,unexpected},{missing:[],unexpected:[]})
})
