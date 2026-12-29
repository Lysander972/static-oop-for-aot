import ts from 'typescript'
import { Expression } from './Expression.js'
import { ArrayEdit } from './ArrayEdit.js'
import { FlowConditions } from './FlowConditions.js'
import { SignatureImplementations } from './SignatureImplementations.js'

type Slot = CallTarget[] & {mayBeUndefined?:boolean}
type Sequence = Slot[]
export type Bindings = ReadonlyMap<ts.Declaration, readonly CallTarget[]>

export interface CallTarget {
  readonly declaration: ts.FunctionLikeDeclaration
  readonly bindings: Bindings
  readonly bound?: readonly ts.Expression[]
  readonly bindingSite?: ts.CallExpression
  readonly creation?: ts.CallExpression
  readonly entryKey?: string|number
  readonly elementIndex?: number
  readonly test?: (expression:ts.Expression)=>boolean|undefined
}

export class CallTargets {
  public readonly signatures: SignatureImplementations
  private readonly checker: ts.TypeChecker
  public readonly conditions: FlowConditions
  private readonly argumentsAtCall = new Map<ts.Symbol, ts.Expression>()
  private readonly liveArrays = new Map<ts.Expression,Sequence>()
  private readonly returnedElements = new Map<ts.CallExpression,Sequence>()
  private readonly boundSequences = new WeakMap<readonly CallTarget[],Sequence[]>()
  private readonly calls: {body:ts.Node; site:ts.Node}[] = []

  public atInvocation<T>(body:ts.Node,site:ts.Node,read:()=>T):T {
    this.calls.push({body,site})
    try {
      return read()
    } finally {
      this.calls.pop()
    }
  }

  private readSite(start:ts.Expression,use:ts.Node):ts.Node {
    let point=use
    for (const {body,site} of this.calls.slice().reverse()) {
      if (point.getSourceFile()===body.getSourceFile() && body.pos<=point.pos && point.end<=body.end &&
          start.getSourceFile()===site.getSourceFile() && (start.pos<body.pos || start.end>body.end))
        point=site
    }
    return point
  }

  public constructor(private readonly program: ts.Program) {
    this.checker = program.getTypeChecker()
    this.conditions = new FlowConditions(this.checker)
    this.signatures = new SignatureImplementations(program)
  }

  public functionMember(call: ts.CallExpression): ts.PropertyAccessExpression | undefined {
    const access = call.expression
    if (!ts.isPropertyAccessExpression(access) || !['call', 'apply', 'bind'].includes(access.name.text)) return
    const declaration = this.checker.getResolvedSignature(call)?.declaration
    if (declaration && this.program.isSourceFileDefaultLibrary(declaration.getSourceFile()) &&
        this.checker.getTypeAtLocation(access.expression).getNonNullableType().getCallSignatures().length) return access
  }

  public implementation(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
    if (ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) {
      if (node.body) return node
      if (node.name) {
        for (const item of this.checker.getSymbolAtLocation(node.name)?.declarations ?? [])
          if ((ts.isMethodDeclaration(item) || ts.isFunctionDeclaration(item)) && item.body)
            return item
      }
    }
    if (ts.isConstructorDeclaration(node))
      return node.parent.members.filter(ts.isConstructorDeclaration).find(item => item.body)
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) ||
        ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) return node
  }

  public bind(
    target: CallTarget,
    args: readonly ts.Expression[],
    caller: Bindings,
    seen = new Set<ts.Expression>(),
  ): Bindings {
    const bindings = new Map(target.bindings)
    for (const [index, parameter] of target.declaration.parameters.filter(item =>
      !ts.isIdentifier(item.name) || item.name.text !== 'this').entries()) {
      const supplied=args[index]
      const defaults=parameter.initializer && this.mayBeUndefined(supplied,caller,seen)
      const argument = supplied ?? parameter.initializer
      const argumentType=argument && this.checker.getTypeAtLocation(argument)
      if (parameter.dotDotDotToken || ts.isArrayBindingPattern(parameter.name) ||
          argumentType?.getNumberIndexType()?.getNonNullableType().getCallSignatures().length) {
        const paths = parameter.dotDotDotToken ? this.sequenceItems(args.slice(index),caller,seen) :
          argument ? this.sequences(argument,supplied?caller:bindings,new Set(seen)) : [[]]
        bindings.set(parameter,this.sequenceBinding(paths))
        if (ts.isArrayBindingPattern(parameter.name))
          for (const [position,element] of parameter.name.elements.entries())
            if (ts.isBindingElement(element))
              bindings.set(element,this.destructure(paths,element,position,bindings,seen))
        continue
      }
      if (!argument) continue
      const scope = args[index] ? caller : bindings
      const value = this.signatures.value(argument)
      if (ts.isObjectLiteralExpression(value) || ts.isJsxAttributes(value)) {
        const type = this.checker.getTypeAtLocation(parameter)
        for (const property of value.properties) {
          if (!property.name || !ts.isIdentifier(property.name)) continue
          const name = property.name.text
          const field = type.getProperty(name)?.valueDeclaration
          if (!field) continue
          const input = ts.isJsxAttribute(property) && property.initializer && ts.isJsxExpression(property.initializer)
            ? property.initializer.expression : ts.isPropertyAssignment(property) ? property.initializer : undefined
          const targets = ts.isMethodDeclaration(property) ? [{declaration: property, bindings: scope}] :
            ts.isShorthandPropertyAssignment(property) ? this.shorthand(property, scope, seen) :
            input && this.checker.getTypeAtLocation(input).getNonNullableType().getCallSignatures().length
              ? this.resolve(input, scope, new Set(seen)) : []
          if (!targets.length) continue
          bindings.set(field, targets)
          if (ts.isObjectBindingPattern(parameter.name))
            for (const element of parameter.name.elements)
              if ((element.propertyName ?? element.name).getText() === name) {
                const fallback=element.initializer && this.usesDefault(element,bindings,value)
                  ? this.resolve(element.initializer,bindings,new Set(seen)) : []
                bindings.set(element,[...targets,...fallback])
              }
        }
      }
      if (!this.checker.getTypeAtLocation(parameter).getNonNullableType().getCallSignatures().length &&
          !argumentType?.getNonNullableType().getCallSignatures().length) continue
      const values = [...this.resolve(argument, scope, new Set(seen))]
      if (supplied && defaults && parameter.initializer)
        values.push(...this.resolve(parameter.initializer,bindings,new Set(seen)))
      if (values.length) bindings.set(parameter, values)
    }
    return bindings
  }

  private sequenceBinding(paths:Sequence[]):CallTarget[] {
    const elements=paths.flatMap(state=>this.indexed(state))
    this.boundSequences.set(elements,paths)
    return elements
  }

  private slot(item:ts.Expression,bindings:Bindings,seen:Set<ts.Expression>):Slot {
    const group:Slot=[...this.resolve(item,bindings,new Set(seen))]
    if (this.mayBeUndefined(item,bindings,seen)) group.mayBeUndefined=true
    return group
  }

  public mayBeUndefined(item:ts.Expression|undefined,bindings:Bindings,seen=new Set<ts.Expression>()):boolean {
    if (!item) return true
    if (!this.conditions.mayBeUndefined(item)) return false
    const input=this.conditions.select(item)
    if (ts.isElementAccessExpression(input)) {
      const index=Expression.number(input.argumentExpression,this.checker)
      if (index!==undefined) return this.sequences(input.expression,bindings,new Set(seen))
        .some(state=>!state[index] || state[index].mayBeUndefined===true)
    }
    if (ts.isCallExpression(input) && ts.isPropertyAccessExpression(input.expression) &&
        ['pop','shift','at'].includes(input.expression.name.text) && this.arrayMethod(input)) {
      if (input.expression.name.text==='at' && input.arguments[0] &&
          Expression.number(input.arguments[0],this.checker)===undefined) return true
      const stored=this.returnedElements.get(input)
      const paths=stored?[stored]:this.arrayResult(input,input.expression,bindings,new Set(seen))
      return paths.some(state=>!state[0] || state[0].mayBeUndefined===true)
    }
    return true
  }

  private destructure(paths:Sequence[],element:ts.BindingElement,position:number,bindings:Bindings,
    seen:Set<ts.Expression>):readonly CallTarget[] {
    if (element.dotDotDotToken) return this.sequenceBinding(paths.map(state=>state.slice(position)))
    return paths.flatMap(state=>{
      const slot=state[position]
      if (element.initializer && (!slot || slot.mayBeUndefined))
        return [...(slot ?? []),...this.resolve(element.initializer,bindings,new Set(seen))]
      return slot ?? []
    })
  }

  public usesDefault(element:ts.BindingElement,bindings:Bindings,argument?:ts.Expression):boolean {
    const pattern=element.parent
    const owner=pattern.parent
    const source=ts.isVariableDeclaration(owner)?owner.initializer:argument
    if (ts.isObjectBindingPattern(pattern)) {
      const key=element.propertyName ?? element.name
      if (!source || !(ts.isIdentifier(key) || ts.isStringLiteralLike(key))) return true
      const receiver=this.conditions.select(source)
      const field=this.checker.getTypeAtLocation(receiver).getProperty(key.text)
      if (!field) return true
      const property=field.valueDeclaration
      if (property && ts.isPropertyAssignment(property))
        return this.conditions.mayBeUndefined(property.initializer)
      const type=this.checker.getTypeOfSymbolAtLocation(field,receiver)
      return (type.isUnion()?type.types:[type]).some(part=>(part.flags & ts.TypeFlags.Undefined)!==0)
    }
    const index=pattern.elements.indexOf(element)
    const missing=(state:Sequence)=>!state[index] || state[index].mayBeUndefined===true
    if (ts.isParameter(owner)) {
      const bound=bindings.get(owner)
      const paths=bound && this.boundSequences.get(bound)
      return !paths || paths.some(missing)
    }
    return !source || this.sequences(source,bindings,new Set()).some(missing)
  }

  private elements(
    expression: ts.Expression,
    bindings: Bindings,
    seen: Set<ts.Expression>,
  ): readonly CallTarget[] {
    return this.sequences(expression,bindings,seen).flatMap(state=>this.indexed(state))
  }

  private indexed(state:Sequence):CallTarget[] {
    return state.flatMap((group,elementIndex)=>group.map(target=>({...target,elementIndex})))
  }

  private sequences(expression:ts.Expression, bindings:Bindings, seen:Set<ts.Expression>):Sequence[] {
    const current=this.arrayIdentity(expression)
    const active=this.liveArrays.get(current) ??
      (ts.isCallExpression(current)?this.returnedElements.get(current):undefined)
    if (active) return [active]
    // Apply the guard at the read before selecting a conditional initializer.
    for (let child: ts.Node = expression; child.parent && !ts.isFunctionLike(child.parent); child = child.parent) {
      const parent = child.parent
      if (!ts.isIfStatement(parent) || parent.expression === child) continue
      const fact = this.conditions.test(parent.expression)
      if (!fact) continue
      const branch = parent.thenStatement === child
      const known = this.conditions.evaluate(parent.expression)
      if (known === undefined)
        return this.conditions.assuming(fact.symbol, fact.positive === branch, () =>
          this.sequences(expression,bindings,seen))
      if (known !== branch) return []
    }
    const initializer = this.signatures.value(expression)
    if (ts.isConditionalExpression(initializer) && this.conditions.evaluate(initializer.condition)===undefined) {
      const choice=this.conditions.test(initializer.condition)
      if (choice) return [false,true].flatMap(flag=>this.conditions.assuming(choice.symbol,flag,()=>
        this.sequences(expression,bindings,new Set(seen))))
    }
    const list = this.arrayIdentity(expression)
    const guard=this.conditions.collectionGuard(list,expression,input=>this.arrayIdentity(input))
    if (guard) return [false,true].flatMap(flag=>this.conditions.assuming(guard,flag,()=>
      this.sequences(expression,bindings,new Set(seen))))
    if (seen.has(list)) return []
    if (ts.isNewExpression(list)) return [this.slots(this.keyed(list,expression,bindings,seen) ?? [])]
    const items = this.collectionSource(list,bindings,seen)
    const owner=ts.isConditionalExpression(initializer) && initializer!==list &&
      !ts.isVariableDeclaration(list.parent) ? initializer : list
    const block=ArrayEdit.block(owner)
    if (!block) return items
    const update = this.editor(list,bindings,seen)
    const removed=new WeakMap<Sequence,Map<ts.CallExpression,Sequence>>()
    // Reverse and tail edits depend on the length of each incoming path.
    const states = this.replay(block, owner, this.readSite(owner,expression), items, (paths,op) => {
      const changed = paths.map(path => {
        const state = path.slice()
        const results=new Map(removed.get(path))
        if (ts.isCallExpression(op) && ts.isPropertyAccessExpression(op.expression) &&
            this.arrayIdentity(op.expression.expression)===list && op.arguments[0] &&
            ['forEach','map','some','every','filter','find','findIndex','findLast','findLastIndex'].includes(op.expression.name.text)) {
          this.traverse(op.expression.name.text,op.arguments[0],bindings,
            state.flatMap((group,i)=>group.map(item=>({...item,elementIndex:i}))),op.expression.expression,state)
        } else if (ts.isCallExpression(op) && ts.isPropertyAccessExpression(op.expression) &&
            this.arrayIdentity(op.expression.expression)===list) {
          const edit=ArrayEdit.read(op,state.length,this.checker)
          if (edit) results.set(op,state.slice(edit.start,edit.start+edit.removed))
          const old=this.liveArrays.get(list)
          this.liveArrays.set(list,state)
          for (const [call,items] of results) this.returnedElements.set(call,items)
          try {
            update(state,op)
          } finally {
            for (const call of results.keys()) this.returnedElements.delete(call)
            if (old) this.liveArrays.set(list,old)
            else this.liveArrays.delete(list)
          }
        } else update(state,op)
        if (results.size) removed.set(state,results)
        return state
      })
      paths.splice(0,paths.length,...changed)
    }, (left,right) => {
      // Equal lengths do not imply the same visit order or filter result.
      const paths=left.slice()
      for (const state of right)
        if (!paths.some(other=>other.length===state.length && state.every((slot,i)=>slot===other[i])))
          paths.push(state)
      return paths
    },(paths,loop)=>{
      if (this.arrayIdentity(loop.expression)!==list) return false
      const changed=paths.map(path=>{
        const state=path.slice()
        this.visitLoop(loop,list,state,update)
        return state
      })
      paths.splice(0,paths.length,...changed)
      return true
    },(paths,loop,count)=>{
      return this.transferLoop(paths,list,loop,count,bindings)
    })
    return states
  }

  private transferLoop(paths:CallTarget[][][],list:ts.Expression,loop:ts.ForStatement,
    count:number,bindings:Bindings):boolean {
    const arrays=new Map<ts.Expression,ts.Expression>()
    const calls:ts.CallExpression[]=[]
    const inspect=(node:ts.Node):void=>{
      if (ts.isFunctionLike(node)) return
      ts.forEachChild(node,inspect)
      if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return
      const receiver=node.expression.expression
      const origin=this.arrayIdentity(receiver)
      if (origin.pos>=loop.pos || !this.arrayMethod(node)) return
      // The first read precedes all mutations of this receiver in the loop body.
      if (!arrays.has(origin)) arrays.set(origin,receiver)
      calls.push(node)
    }
    const statements=ts.isBlock(loop.statement)?loop.statement.statements:[loop.statement]
    if (!statements.every(ts.isExpressionStatement)) return false
    inspect(loop.statement)
    if (!arrays.has(list) || arrays.size<2) return false
    const initial=new Map<ts.Expression,CallTarget[][]>()
    for (const [array,receiver] of arrays) {
      if (array===list) continue
      initial.set(array,this.slots(this.elements(receiver,bindings,new Set())))
    }
    for (const path of paths) {
      for (const [array,state] of initial) this.liveArrays.set(array,state.slice())
      this.liveArrays.set(list,path)
      try {
        for (let i=0;i<count;i++) {
          for (const call of calls) {
            if (!ts.isPropertyAccessExpression(call.expression)) continue
            const array=this.arrayIdentity(call.expression.expression)
            const state=this.liveArrays.get(array)
            if (!state) continue
            const change=ArrayEdit.read(call,state.length,this.checker)
            if (change) this.returnedElements.set(call,state.slice(change.start,change.start+change.removed))
            this.editor(array,bindings,new Set())(state,call)
          }
        }
      } finally {
        for (const array of arrays.keys()) this.liveArrays.delete(array)
        for (const call of calls) this.returnedElements.delete(call)
      }
    }
    return true
  }

  private editor(list:ts.Expression,bindings:Bindings,seen:Set<ts.Expression>) {
    const read = (item: ts.Expression) => this.slot(this.source(item),bindings,seen)
    const update = (state: CallTarget[][], op: ts.Expression): void => {
      if (ts.isBinaryExpression(op) && op.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(op.left) && op.left.name.text === 'length' &&
          this.arrayIdentity(op.left.expression) === list) {
        const size = this.checker.getTypeAtLocation(op.right)
        if (size.isNumberLiteral() && size.value >= 0) state.splice(size.value)
        return
      }
      if (ts.isBinaryExpression(op) && op.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isElementAccessExpression(op.left) && this.arrayIdentity(op.left.expression) === list) {
        const index = this.checker.getTypeAtLocation(op.left.argumentExpression)
        const incoming = read(op.right)
        if (index.isNumberLiteral()) state.splice(index.value, 1, incoming)
        else if (ts.isPropertyAccessExpression(op.left.argumentExpression) &&
            op.left.argumentExpression.name.text === 'length' &&
            this.signatures.value(op.left.argumentExpression.expression) === list) state.push(incoming)
        else for (let i = 0; i < state.length; i++) state.splice(i,1,[...(state[i] ?? []), ...incoming])
      }
      if (!ts.isCallExpression(op) || !ts.isPropertyAccessExpression(op.expression) ||
          this.arrayIdentity(op.expression.expression) !== list) return
      if (ArrayEdit.reorder(op.expression.name.text,op.arguments,this.checker,state,read)) return
      if (op.expression.name.text === 'copyWithin') state.fill([...new Set(state.flat())])
      if (op.expression.name.text === 'fill' && op.arguments[0]) {
        const targets = read(op.arguments[0])
        for (let i=0; i<state.length; i++) state.splice(i,1,[...(state[i] ?? []), ...targets])
      }
      const edit = ArrayEdit.read(op, state.length, this.checker)
      if (edit) {
        const inserted=edit.inserted.flatMap(arg=>{
          if (!ts.isSpreadElement(arg)) return [read(arg)]
          if (this.arrayIdentity(arg.expression)===list) return state.slice()
          return this.slots(this.elements(arg.expression,bindings,new Set(seen)))
        })
        state.splice(edit.start,edit.removed,...inserted)
      }
    }
    return update
  }

  private applyBody(body:ts.Node, state:CallTarget[][],
    update:(state:CallTarget[][],op:ts.Expression)=>void, test:(value:ts.Expression)=>boolean|undefined):void {
    const visit = (node:ts.Node):boolean=>{
      if (ts.isBlock(node)) {
        for (const part of node.statements) if (!visit(part)) return false
      } else if (ts.isIfStatement(node)) {
        const result=test(node.expression)
        if (result!==undefined) {
          const arm=result?node.thenStatement:node.elseStatement
          if (arm) return visit(arm)
        }
      } else if (ts.isExpressionStatement(node)) update(state,node.expression)
      else if (ts.isExpression(node)) update(state,node)
      else if (ts.isReturnStatement(node) || ts.isBreakStatement(node) || ts.isContinueStatement(node)) return false
      return true
    }
    visit(body)
  }

  private loopElements(loop:ts.ForOfStatement,bindings:Bindings,seen:Set<ts.Expression>,use:ts.Expression):readonly CallTarget[] {
    const paths=this.sequences(loop.expression,bindings,seen)
    const list=this.arrayIdentity(loop.expression)
    if (!ts.isBlock(loop.statement)) return paths.flatMap(state=>this.indexed(state))
    const update=this.editor(list,bindings,seen)
    return paths.flatMap(state=>this.visitLoop(loop,list,state.slice(),update,use,bindings))
  }

  private visitLoop(loop:ts.ForOfStatement,list:ts.Expression,slots:CallTarget[][],
    update:(state:CallTarget[][],op:ts.Expression)=>void,use?:ts.Expression,bindings:Bindings=new Map()):readonly CallTarget[] {
    const visited:CallTarget[]=[]
    const counters=new Map<ts.Declaration,number>()
    const variable=ts.isVariableDeclarationList(loop.initializer)?loop.initializer.declarations[0]:undefined
    for (const part of ts.isBlock(loop.statement)?loop.statement.statements:[loop.statement]) {
      if (!ts.isExpressionStatement(part)) continue
      const expr=part.expression
      if ((ts.isPostfixUnaryExpression(expr)||ts.isPrefixUnaryExpression(expr)) &&
          expr.operator===ts.SyntaxKind.PlusPlusToken) {
        const symbol=this.checker.getSymbolAtLocation(expr.operand)?.valueDeclaration
        if (symbol && ts.isVariableDeclaration(symbol) && symbol.initializer &&
            Expression.number(symbol.initializer,this.checker)===0) counters.set(symbol,0)
      }
    }
    // An array iterator observes appended entries. Stop re-evaluating an unbounded
    // append once it can only repeat targets already visited.
    const initial=slots.length
    const processed=new Set<ts.FunctionLikeDeclaration>()
    for (let i=0;i<slots.length;i++) {
      const group=slots[i] ?? []
      if (i>=initial && group.every(item=>processed.has(item.declaration))) break
      const scope=new Map(bindings)
      if (variable) scope.set(variable,group)
      for (const item of group) processed.add(item.declaration)
      const test=(expression:ts.Expression):boolean|undefined=>{
        if (!ts.isBinaryExpression(expression)) return this.conditions.evaluate(expression)
        const left=expression.left
        const local=this.checker.getSymbolAtLocation(left)?.valueDeclaration
        const value=local && counters.has(local)?counters.get(local):
          ts.isPropertyAccessExpression(left) && left.name.text==='length' &&
          this.arrayIdentity(left.expression)===list ? slots.length:undefined
        const number=Expression.number(expression.right,this.checker)
        if (value===undefined || number===undefined)
          return this.matches(expression,scope,new Set(),undefined,i,undefined,undefined)
        return FlowConditions.compare(value,number,expression.operatorToken.kind)
      }
      let reached=false
      const execute=(part:ts.Statement):'next'|'skip'|'stop'=>{
        if (ts.isBlock(part)) {
          for (const child of part.statements) {
            const result=execute(child)
            if (result!=='next') return result
          }
          return 'next'
        }
        if (ts.isIfStatement(part)) {
          const result=test(part.expression)
          if (result!==undefined) {
            const branch=result?part.thenStatement:part.elseStatement
            return branch?execute(branch):'next'
          }
        }
        if (use && part.pos<=use.pos && use.end<=part.end) reached=true
        if (ts.isContinueStatement(part)) return 'skip'
        if (ts.isBreakStatement(part)||ts.isReturnStatement(part)||ts.isThrowStatement(part)) return 'stop'
        if (ts.isExpressionStatement(part)) {
          const expr=part.expression
          if ((ts.isPrefixUnaryExpression(expr)||ts.isPostfixUnaryExpression(expr)) &&
              expr.operator===ts.SyntaxKind.PlusPlusToken) {
            const local=this.checker.getSymbolAtLocation(expr.operand)?.valueDeclaration
            const n=local && counters.get(local)
            if (local && n!==undefined) counters.set(local,n+1)
          }
          update(slots,expr)
        }
        return 'next'
      }
      const result=execute(loop.statement)
      if (reached) visited.push(...group)
      if (result==='stop') break
    }
    return visited
  }

  private slots(items:readonly CallTarget[]):CallTarget[][] {
    const slots:CallTarget[][]=[]
    for (const [i,item] of items.entries()) {
      const index=item.elementIndex ?? i
      const group=slots[index] ?? []
      group.push(item)
      slots[index]=group
    }
    return slots
  }


  private replay<T>(
    block: ts.Block | ts.SourceFile, start: ts.Expression, use: ts.Node, initial: T[],
    update: (state: T[], op: ts.Expression) => void, merge: (left: T[], right: T[]) => T[],
    iterate?: (state:T[],loop:ts.ForOfStatement)=>boolean,
    transfer?: (state:T[],loop:ts.ForStatement,count:number)=>boolean,
  ): T[] {
    const active = new Set<ts.Node>()
    const flow = this.conditions
    const visit = (statement: ts.Statement, input: T[], inside: boolean): T[] | undefined => {
      if (!inside && (statement.end <= start.end || statement.pos >= use.pos)) return input
      if (ts.isBlock(statement)) return sequence(statement.statements,input,inside)
      if (ts.isIfStatement(statement)) {
        const yes = statement.thenStatement
        const no = statement.elseStatement
        const known = flow.evaluate(statement.expression)
        if (known === true) return visit(yes,input,inside)
        if (known === false) return no ? visit(no,input,inside) : input
        if (!inside && yes.pos <= use.pos && use.end <= yes.end) return visit(yes,input,inside)
        if (!inside && no && no.pos <= use.pos && use.end <= no.end) return visit(no,input,inside)
        const a = visit(yes,input.slice(),inside)
        const b = no ? visit(no,input.slice(),inside) : input
        return a && b ? merge(a,b) : a ?? b
      }
      if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement))
        return !inside && statement.end > use.pos ? input : undefined
      if (!inside && statement.end > use.pos) {
        // The receiver is evaluated before the arguments, including edits in a call chain.
        const prior = (part:ts.Node):void=>{
          if (ts.isFunctionLike(part) || part.pos >= use.pos) return
          ts.forEachChild(part,prior)
          if (ts.isCallExpression(part) && part.end <= use.pos) update(input,part)
        }
        prior(statement)
        return input
      }
      if (ts.isForStatement(statement) || ts.isForOfStatement(statement) ||
          ts.isWhileStatement(statement) || ts.isDoStatement(statement)) {
        let count: number | undefined
        if (ts.isForStatement(statement)) count = flow.iterations(statement)
        else if (ts.isForOfStatement(statement)) {
          if (iterate?.(input,statement)) return input
          const iterable = flow.select(statement.expression)
          if (ts.isArrayLiteralExpression(iterable) && !iterable.elements.some(ts.isSpreadElement))
            count = iterable.elements.length
        } else if (flow.evaluate(statement.expression) === false) count = ts.isDoStatement(statement) ? 1 : 0
        if (count === 0) return input
        if (count!==undefined && ts.isForStatement(statement) && !inside && transfer?.(input,statement,count))
          return input
        // Skip unrelated loops before expanding iterations for a particular collection.
        const touches = (part: ts.Node): true | undefined => {
          if (ts.isIdentifier(part) && this.source(part) === start) return true
          if (ts.isCallExpression(part) && ts.isIdentifier(part.expression)) {
            const callable = this.source(part.expression)
            if (ts.isArrowFunction(callable) || ts.isFunctionExpression(callable) ||
                this.checker.getSymbolAtLocation(callable)?.valueDeclaration?.kind === ts.SyntaxKind.FunctionDeclaration)
              return true
          }
          return ts.forEachChild(part,touches)
        }
        if (!touches(statement.statement)) return input
        if (ts.isForStatement(statement) && count!==undefined && statement.initializer &&
            ts.isVariableDeclarationList(statement.initializer)) {
          const counter=statement.initializer.declarations[0]
          const symbol=counter && this.checker.getSymbolAtLocation(counter.name)
          const offset=counter?.initializer && Expression.number(counter.initializer,this.checker)
          const parts=ts.isBlock(statement.statement)?statement.statement.statements:[statement.statement]
          let current=input
          for (let i=0;i<count;i++) {
            const stop=flow.atIndex(symbol,(offset ?? 0)+i,()=>{
              for (const part of parts) {
                const truth=ts.isIfStatement(part)?flow.evaluate(part.expression):undefined
                const child=ts.isIfStatement(part)&&truth!==undefined ? (truth?part.thenStatement:part.elseStatement):part
                if (!child) continue
                if (ts.isBreakStatement(child)) return true
                if (ts.isContinueStatement(child)) return false
                const next=visit(child,current,true)
                if (!next) return true
                current=next
              }
              return false
            })
            if (stop) break
          }
          return current
        }
        const state = visit(statement.statement,input.slice(),true)
        if (!state) return count === undefined ? input : undefined
        if (count === undefined) return merge(input,state)
        let current: T[] | undefined = state
        for (let i=1; i<count && current; i++) current = visit(statement.statement,current,true)
        return current
      }
      const nested = (part:ts.Node,state:T[]):T[]=>{
        if (ts.isFunctionLike(part)) return state
        if (ts.isConditionalExpression(part) || (ts.isBinaryExpression(part) &&
            (part.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken ||
             part.operatorToken.kind===ts.SyntaxKind.BarBarToken))) {
          const condition=ts.isConditionalExpression(part)?part.condition:part.left
          const yes=ts.isConditionalExpression(part)?part.whenTrue:
            part.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken?part.right:undefined
          const no=ts.isConditionalExpression(part)?part.whenFalse:
            part.operatorToken.kind===ts.SyntaxKind.BarBarToken?part.right:undefined
          const after=nested(condition,state)
          const known=flow.evaluate(condition)
          const branch=(arm:ts.Expression|undefined,truth:boolean)=>
            arm?flow.when(condition,truth,()=>nested(arm,after.slice())):after
          if (known!==undefined) return branch(known?yes:no,known)
          return merge(branch(yes,true),branch(no,false))
        }
        let result=state
        ts.forEachChild(part,child=>{result=nested(child,result)})
        if (ts.isCallExpression(part) || ts.isBinaryExpression(part)) update(result,part)
        return result
      }
      if (ts.isVariableStatement(statement)) {
        let state=input
        for (const variable of statement.declarationList.declarations)
          if (variable.initializer && variable.initializer !== start) state=nested(variable.initializer,state)
        return state
      }
      if (!ts.isExpressionStatement(statement)) return input
      const op = statement.expression
      const evaluated=nested(op,input)
      if (evaluated!==input) return evaluated
      if (!ts.isCallExpression(op)) return input
      const target = this.signatures.value(op.expression)
      const fn = ts.isArrowFunction(target) || ts.isFunctionExpression(target) ? target :
        this.checker.getResolvedSignature(op)?.declaration
      if (!fn || !ts.isFunctionLike(fn) || !('body' in fn) || !fn.body || active.has(fn) ||
          fn.getSourceFile().isDeclarationFile) return input
      const captured = fn.pos > start.end && fn.end <= block.end && fn.getSourceFile() === start.getSourceFile()
      const entries: [ts.Symbol, ts.Expression][] = []
      for (const [i,arg] of op.arguments.entries()) {
        const parameter = fn.parameters[i]
        if (!parameter) continue
        const value = this.source(arg)
        const symbol = this.checker.getSymbolAtLocation(parameter.name)
        if (symbol) entries.push([symbol,value])
      }
      if (!captured && !entries.some(([,value]) => value === start)) return input
      active.add(fn)
      for (const [symbol,value] of entries) this.argumentsAtCall.set(symbol,value)
      const body = fn.body
      let result = input
      if (ts.isBlock(body)) result = sequence(body.statements,input,true) ?? input
      else update(input,body)
      for (const [symbol] of entries) this.argumentsAtCall.delete(symbol)
      active.delete(fn)
      return result
    }
    const sequence = (statements: readonly ts.Statement[], input: T[], inside: boolean): T[] | undefined => {
      let state: T[] | undefined = input
      for (const statement of statements) {
        if (!state) break
        state = visit(statement,state,inside)
      }
      return state
    }
    const required = flow.required(use,block)
    const read = (index:number):T[]=>{
      for (let i=index;i<required.length;i++) {
        const constraint=required[i]
        if (!constraint) continue
        const {condition,truth}=constraint
        const fact=flow.test(condition)
        if (!fact) continue
        const known=flow.evaluate(condition)
        if (known !== undefined && known !== truth) return []
        return flow.assuming(fact.symbol,fact.positive===truth,()=>read(i+1))
      }
      return sequence(block.statements,initial,false) ?? []
    }
    return read(0)
  }

  private arrayIdentity(expression:ts.Expression):ts.Expression {
    return ArrayEdit.storage(this.source(expression),this.checker)
  }

  private source(expression: ts.Expression): ts.Expression {
    const value = this.conditions.select(expression)
    if (!ts.isIdentifier(value)) return value
    const symbol = this.checker.getSymbolAtLocation(value)
    return symbol ? this.argumentsAtCall.get(symbol) ?? value : value
  }

  private collectionSource(
    list: ts.Expression, bindings: Bindings, seen: Set<ts.Expression>,
  ): Sequence[] {
    const nested = new Set(seen).add(list)
    if (ts.isConditionalExpression(list))
      return [list.whenTrue,list.whenFalse].flatMap(item => this.sequences(item,bindings,new Set(nested)))
    if (!ts.isCallExpression(list)) return this.initialElements(list,bindings,seen)
    const access = list.expression
    const declaration = this.checker.getResolvedSignature(list)?.declaration
    if (ts.isPropertyAccessExpression(access) && declaration &&
        this.program.isSourceFileDefaultLibrary(declaration.getSourceFile())) {
      if (access.name.text === 'from' && list.arguments[0] &&
          this.checker.getTypeAtLocation(access.expression).getSymbol()?.name === 'ArrayConstructor') {
        const input = list.arguments[0]
        const source = this.sequences(input,bindings,nested)
        const transform = list.arguments[1]
        return transform ? source.map(state=>this.slots(this.transform(input,this.indexed(state),transform,false,bindings,seen))) : source
      }
      if (access.name.text === 'values') return this.sequences(access.expression,bindings,nested)
      if (this.arrayMethod(list)) return this.arrayResult(list,access,bindings,nested)
      return []
    }
    const results: Sequence[] = []
    for (const target of this.resolve(access,bindings,nested)) {
      const body = target.declaration.body
      if (!body) continue
      const scope = this.bind(target,list.arguments,bindings,nested)
      this.atInvocation(body,list,()=>this.conditions.withArguments(target.declaration,list.arguments,()=>
        this.returns(body,input=>results.push(...this.sequences(input,scope,new Set(nested))))))
    }
    return results
  }

  private arrayResult(
    call:ts.CallExpression, access:ts.PropertyAccessExpression, bindings:Bindings,
    seen:Set<ts.Expression>,
  ):Sequence[] {
    const method = access.name.text
    const input = access.expression
    let paths = this.sequences(input,bindings,new Set(seen))
    if (method === 'concat') {
      for (const argument of call.arguments) {
        const type=this.checker.getTypeAtLocation(argument)
        const suffixes = this.checker.isArrayType(type) || this.checker.isTupleType(type)
          ? this.sequences(argument,bindings,new Set(seen)) : [[[...this.resolve(argument,bindings,new Set(seen))]]]
        paths = paths.flatMap(state=>suffixes.map(suffix=>state.concat(suffix)))
      }
      return paths
    }
    return paths.map(state=>{
      const callback = call.arguments[0]
      if ((method === 'find' || method === 'findLast') && callback) {
        const steps = this.traverse(method,callback,bindings,this.indexed(state),input)
        return [steps.filter(step=>step.result!==false).map(step=>step.element)]
      }
      if (method === 'toReversed') return state.slice().reverse()
      if (method === 'reverse' || method === 'fill' || method === 'copyWithin') {
        const result=state.slice()
        this.editor(this.arrayIdentity(input),bindings,seen)(result,call)
        return result
      }
      if (method === 'at') {
        const position = callback && Expression.number(callback,this.checker)
        if (position===undefined) return state
        const item=state.at(position)
        return item?[item]:[]
      }
      if (['slice','splice','shift','pop'].includes(method)) {
        const edit = method === 'slice' ? ArrayEdit.slice(call,state.length,this.checker) :
          ArrayEdit.read(call,state.length,this.checker)
        return edit ? state.slice(edit.start,edit.start+edit.removed) : state
      }
      if (!callback || (method !== 'map' && method !== 'filter')) return []
      return this.slots(this.transform(input,this.indexed(state),callback,method === 'filter',bindings,seen))
    })
  }

  private transform(input:ts.Expression,source:readonly CallTarget[],callback:ts.Expression,filter:boolean,bindings:Bindings,
    seen:Set<ts.Expression>):readonly CallTarget[] {
    const result:CallTarget[] = []
    const original = this.source(input)
    const data = ts.isArrayLiteralExpression(original) ? original.elements : []
    const elements = source.length
      ? source.map((item,i)=>({item,position:item.elementIndex ?? i}))
      : data.map((_,position)=>({item:undefined,position}))
    for (const target of this.resolve(callback,bindings,new Set(seen))) {
      const {parameters,body} = target.declaration
      if (!body) continue
      const [parameter,position] = parameters.filter(p=>!ts.isIdentifier(p.name) || p.name.text !== 'this')
      const returned = ts.isBlock(body) && body.statements.length === 1 ? body.statements[0] : body
      const value = returned && ts.isReturnStatement(returned) ? returned.expression : returned
      let index = 0
      for (const entry of elements) {
        const item = entry.item
        const scope = new Map(target.bindings)
        if (parameter && item) scope.set(parameter,[item])
        const matches = (expression:ts.Expression) =>
          this.matches(expression,scope,seen,position,entry.position,parameter,data[entry.position])
        if (!filter) {
          let selected = body
          if (value && ts.isConditionalExpression(value)) {
            const result = matches(value.condition)
            if (result !== undefined) selected = result ? value.whenTrue : value.whenFalse
          }
          for (const mapped of this.returned(selected,scope,new Set(seen)))
            result.push({...mapped,elementIndex:entry.position})
        } else if (item) {
          if (value && ts.isExpression(value) && matches(value) === false) continue
          result.push({...item,elementIndex:index})
        }
        index++
      }
    }
    return result
  }

  private matches(condition:ts.Expression,bindings:Bindings,seen:Set<ts.Expression>,
    position:ts.ParameterDeclaration|undefined,index:string|number,
    parameter:ts.ParameterDeclaration|undefined,element:ts.Expression|undefined):boolean|undefined {
    const test = Expression.memberExpression(condition)
    if (ts.isPrefixUnaryExpression(test) && test.operator===ts.SyntaxKind.ExclamationToken) {
      const value = this.matches(test.operand,bindings,seen,position,index,parameter,element)
      return value === undefined ? undefined : !value
    }
    if (!ts.isBinaryExpression(test)) return this.conditions.evaluate(test)
    const op = test.operatorToken.kind
    if (op===ts.SyntaxKind.AmpersandAmpersandToken || op===ts.SyntaxKind.BarBarToken) {
      const left=this.matches(test.left,bindings,seen,position,index,parameter,element)
      const right=this.matches(test.right,bindings,seen,position,index,parameter,element)
      if (op===ts.SyntaxKind.AmpersandAmpersandToken) {
        if (left===false||right===false) return false
        return left===true&&right===true ? true : undefined
      }
      if (left===true||right===true) return true
      return left===false&&right===false ? false : undefined
    }
    const literal = (arg:ts.Expression) => {
      const symbol = this.checker.getSymbolAtLocation(arg)?.valueDeclaration
      if (position && symbol === position) return index
      const input = parameter && element && symbol === parameter ? element : arg
      const type = this.checker.getTypeAtLocation(input)
      return type.isStringLiteral() ? type.value : Expression.number(input,this.checker)
    }
    const a = literal(test.left)
    const b = literal(test.right)
    if (typeof a==='number' && typeof b==='number') return FlowConditions.compare(a,b,op)
    if (op !== ts.SyntaxKind.EqualsEqualsEqualsToken && op !== ts.SyntaxKind.ExclamationEqualsEqualsToken) return
    if (a !== undefined && b !== undefined) return (a === b) === (op === ts.SyntaxKind.EqualsEqualsEqualsToken)
    const left = this.resolve(test.left,bindings,new Set(seen))
    const right = this.resolve(test.right,bindings,new Set(seen))
    if (left.length !== 1 || right.length !== 1) return
    const same = left[0]?.declaration === right[0]?.declaration && left[0]?.bindingSite === right[0]?.bindingSite &&
      left[0]?.creation === right[0]?.creation
    return same === (op === ts.SyntaxKind.EqualsEqualsEqualsToken)
  }

  private initialElements(
    expression: ts.Expression,
    bindings: Bindings,
    seen: Set<ts.Expression>,
  ): Sequence[] {
    const list = this.signatures.value(expression)
    if (seen.has(list)) return []
    if (ts.isIdentifier(list)) {
      const declaration = this.checker.getSymbolAtLocation(list)?.valueDeclaration
      const bound=declaration && bindings.get(declaration)
      if (bound) return this.boundSequences.get(bound) ?? [this.slots(bound)]
      const rest=ArrayEdit.rest(list)
      if (rest?.owner.initializer)
        return this.sequences(rest.owner.initializer,bindings,new Set(seen).add(list)).map(state=>state.slice(rest.offset))
      return [[]]
    }
    if (!ts.isArrayLiteralExpression(list)) return [[]]
    seen.add(list)
    return this.sequenceItems(list.elements,bindings,seen)
  }

  private sequenceItems(items:readonly ts.Expression[],bindings:Bindings,seen:Set<ts.Expression>):Sequence[] {
    let paths:Sequence[] = [[]]
    for (const item of items) {
      if (ts.isSpreadElement(item)) {
        const parts = this.sequences(item.expression, bindings, new Set(seen))
        paths = paths.flatMap(state=>parts.map(part=>state.concat(part)))
      } else {
        const group = this.slot(item,bindings,seen)
        for (const state of paths) state.push(group)
      }
    }
    return paths
  }

  private arrayMethod(call: ts.CallExpression): boolean {
    const access = call.expression
    if (!ts.isPropertyAccessExpression(access)) return false
    const signature = this.checker.getResolvedSignature(call)?.declaration
    const type = this.checker.getTypeAtLocation(access.expression)
    return !!signature && this.program.isSourceFileDefaultLibrary(signature.getSourceFile()) &&
        (this.checker.isArrayType(type) || this.checker.isTupleType(type))
  }

  private keyed(
    receiver: ts.Expression, use: ts.Expression, bindings: Bindings,
    seen: Set<ts.Expression>, key?: ts.Expression,
  ): readonly CallTarget[] | undefined {
    const collection = this.source(receiver)
    if (!ts.isNewExpression(collection) || !ts.isVariableDeclaration(collection.parent)) return
    const type = this.checker.getTypeAtLocation(collection).getSymbol()
    if (!type || !['Map','Set'].includes(type.name) ||
        !type.declarations?.some(d => this.program.isSourceFileDefaultLibrary(d.getSourceFile()))) return
    const block = collection.parent.parent.parent.parent
    if (!ts.isBlock(block) && !ts.isSourceFile(block)) return
    const identity = (input: ts.Expression): string | number | ts.Symbol | ts.Expression => {
      const value = this.signatures.value(input)
      const literal = this.checker.getTypeAtLocation(value)
      if (literal.isStringLiteral() || literal.isNumberLiteral()) return literal.value
      return this.checker.getSymbolAtLocation(value) ?? value
    }
    const lookup = key && identity(key)
    const different = new Set<ReturnType<typeof identity>>()
    const equal = new Set<ReturnType<typeof identity>>()
    if (lookup !== undefined) {
      equal.add(lookup)
      for (const guard of this.conditions.required(use,block)) {
        const condition = Expression.memberExpression(guard.condition)
        if (!ts.isBinaryExpression(condition)) continue
        const op = condition.operatorToken.kind
        if (op !== ts.SyntaxKind.EqualsEqualsEqualsToken && op !== ts.SyntaxKind.ExclamationEqualsEqualsToken) continue
        const a = identity(condition.left)
        const b = identity(condition.right)
        if (a !== lookup && b !== lookup) continue
        const matches = (op === ts.SyntaxKind.EqualsEqualsEqualsToken) === guard.truth
        const other = a === lookup ? b : a
        if (matches) equal.add(other)
        else different.add(other)
      }
    }
    const possible = (candidate:ReturnType<typeof identity>):boolean =>
      lookup === undefined || equal.has(candidate) || (!different.has(candidate) &&
        (typeof lookup === 'object' || typeof candidate === 'object'))
    const initial = this.keyedEntries(collection,this.readSite(collection,use),identity,new Set(),equal)
    return initial.filter(entry=>possible(entry.key))
      .flatMap(entry => this.resolve(entry.value, bindings, new Set(seen).add(collection)).map(target=>
        typeof entry.key==='object'?target:{...target,entryKey:entry.key}))
  }

  private keyedEntries<K>(
    collection: ts.NewExpression, use: ts.Node, identity: (input:ts.Expression)=>K,
    visited: Set<ts.Expression>, equal:ReadonlySet<K>,
  ): {key:K; value:ts.Expression}[] {
    if (visited.has(collection) || !ts.isVariableDeclaration(collection.parent)) return []
    visited.add(collection)
    const block = collection.parent.parent.parent.parent
    if (!ts.isBlock(block) && !ts.isSourceFile(block)) return []
    const type = this.checker.getTypeAtLocation(collection).getSymbol()
    const initial: {key:K; value:ts.Expression}[] = []
    const first = collection.arguments?.[0]
    const seed = first && this.signatures.value(first)
    if (first && seed && ts.isNewExpression(seed))
      initial.push(...this.keyedEntries(seed,first,identity,visited,equal))
    if (seed && ts.isArrayLiteralExpression(seed)) {
      for (const value of seed.elements) {
        if (type?.name === 'Set') initial.push({key:identity(value), value})
        else if (ts.isArrayLiteralExpression(value) && value.elements[0] && value.elements[1])
          initial.push({key:identity(value.elements[0]), value:value.elements[1]})
      }
    }
    return this.replay(block, collection, use, initial, (state, op) => {
      if (!ts.isCallExpression(op) || !ts.isPropertyAccessExpression(op.expression) ||
          this.source(op.expression.expression) !== collection) return
      const name = op.expression.name.text
      if (name === 'clear') state.splice(0)
      const item = op.arguments[0]
      if (!item || !['add','set','delete'].includes(name)) return
      const current = identity(this.source(item))
      const previous=state.findIndex(entry=>entry.key===current)
      // A definite write or deletion of the queried key supersedes all earlier candidates.
      if (equal.has(current)) state.splice(0)
      else for (let i = state.length - 1; i >= 0; i--)
        if (state[i]?.key === current) state.splice(i,1)
      const position=previous<0?state.length:previous
      if (name === 'set' && op.arguments[1]) state.splice(position,0,{key:current,value:this.source(op.arguments[1])})
      if (name === 'add') state.splice(position,0,{key:current,value:this.source(item)})
    },(left,right) => [...new Set([...left,...right])])
  }

  private entryValues(binding:ts.BindingElement,loop:ts.ForOfStatement,read:ts.Expression,
    bindings:Bindings,seen:Set<ts.Expression>):readonly CallTarget[] {
    const pattern=binding.parent
    if (!ts.isArrayBindingPattern(pattern) || pattern.elements[1]!==binding) return []
    const iterable=this.source(loop.expression)
    const receiver=ts.isCallExpression(iterable) && ts.isPropertyAccessExpression(iterable.expression) &&
      iterable.expression.name.text==='entries' ? iterable.expression.expression : iterable
    const map=this.source(receiver)
    if (!ts.isNewExpression(map) || this.checker.getTypeAtLocation(map).getSymbol()?.name!=='Map') return []
    const key=pattern.elements[0]
    const identity=(value:ts.Expression)=>{
      const type=this.checker.getTypeAtLocation(value)
      return type.isStringLiteral()||type.isNumberLiteral()?type.value:this.checker.getSymbolAtLocation(value)??value
    }
    const guards=this.conditions.required(read,loop)
    const controls=ts.isBlock(loop.statement)?loop.statement.statements:[loop.statement]
    const entries=this.keyedEntries(map,loop,identity,new Set(),new Set())
    const reachable:CallTarget[]=[]
    for (const entry of entries) {
      const test=(condition:ts.Expression):boolean|undefined=>{
        if (!key || !ts.isBindingElement(key) || !ts.isBinaryExpression(condition)) return
        const op=condition.operatorToken.kind
        if (op!==ts.SyntaxKind.EqualsEqualsEqualsToken && op!==ts.SyntaxKind.ExclamationEqualsEqualsToken) return
        const a=this.checker.getSymbolAtLocation(condition.left)?.valueDeclaration
        const b=this.checker.getSymbolAtLocation(condition.right)?.valueDeclaration
        if (a!==key && b!==key) return
        const other=identity(a===key?condition.right:condition.left)
        if (typeof other==='object' || typeof entry.key==='object') return
        return (entry.key===other)===(op===ts.SyntaxKind.EqualsEqualsEqualsToken)
      }
      let skip=false
      let stop=false
      for (const part of controls) {
        if (!ts.isIfStatement(part)) continue
        const value=test(part.expression)
        if (value===undefined) continue
        const selected=value?part.thenStatement:part.elseStatement
        const action=selected && ts.isBlock(selected)?selected.statements.at(-1):selected
        if (!action) continue
        stop=ts.isBreakStatement(action)||ts.isReturnStatement(action)||ts.isThrowStatement(action)
        if (stop||ts.isContinueStatement(action)) {
          skip=action.end<=read.pos
          break
        }
      }
      if (!skip && guards.every(({condition,truth})=>(test(condition)??truth)===truth))
        reachable.push(...this.resolve(entry.value,bindings,new Set(seen)))
      if (stop) break
    }
    return reachable
  }

  private mapValue(
    call: ts.CallExpression, bindings: Bindings, seen: Set<ts.Expression>,
  ): readonly CallTarget[] | undefined {
    const access = call.expression
    if (ts.isPropertyAccessExpression(access) && access.name.text === 'get' && call.arguments[0])
      return this.keyed(access.expression, call, bindings, seen, call.arguments[0])
  }

  public knownSelection(expression: ts.Expression): boolean {
    const value = Expression.memberExpression(expression)
    let receiver:ts.Expression
    if (ts.isElementAccessExpression(value)) receiver=value.expression
    else if (ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression) &&
        ['at','pop','shift','find','findLast'].includes(value.expression.name.text) && this.arrayMethod(value))
      receiver=value.expression.expression
    else {
      if (!ts.isIdentifier(value)) return false
      const local = this.checker.getSymbolAtLocation(value)?.valueDeclaration
      if (!local || !ts.isVariableDeclaration(local) || !ts.isVariableDeclarationList(local.parent) ||
          !ts.isForOfStatement(local.parent.parent)) return false
      receiver=local.parent.parent.expression
    }
    return this.knownCollection(receiver)
  }

  private knownCollection(receiver:ts.Expression):boolean {
    const source = this.source(receiver)
    if (ts.isArrayLiteralExpression(source)) return true
    if (ts.isNewExpression(source)) return ['Map','Set'].includes(this.checker.getTypeAtLocation(source).getSymbol()?.name ?? '')
    if (!ts.isCallExpression(source) || !ts.isPropertyAccessExpression(source.expression)) return false
    const declaration = this.checker.getResolvedSignature(source)?.declaration
    return !!declaration && this.program.isSourceFileDefaultLibrary(declaration.getSourceFile()) &&
      ['slice','splice','map','filter','concat','values','from','reverse','toReversed','fill','copyWithin'].includes(source.expression.name.text)
  }

  public iteration(call: ts.CallExpression, bindings: Bindings): readonly CallTarget[] | undefined {
    const access = call.expression
    if (!ts.isPropertyAccessExpression(access)) return
    const signature = this.checker.getResolvedSignature(call)?.declaration
    if (!signature || !this.program.isSourceFileDefaultLibrary(signature.getSourceFile())) return
    const type = this.checker.getTypeAtLocation(access.expression)
    const method = access.name.text
    const owner = type.getSymbol()?.name
    const keyed = owner === 'Map' || owner === 'Set' || owner === 'WeakMap' || owner === 'WeakSet'
    if (keyed && ['set','add','has','get','delete'].includes(method)) return []
    if (keyed ? method !== 'forEach' : !this.arrayMethod(call)) return
    if (['push','unshift','splice','fill','includes','indexOf','lastIndexOf','concat','with'].includes(method)) return []
    if (!['forEach','map','flatMap','filter','every','some','find','findIndex','findLast','findLastIndex'].includes(method)) return
    const callback = call.arguments[0]
    if (!callback) return
    if (!keyed && !type.getNumberIndexType()?.getNonNullableType().getCallSignatures().length) return
    const paths = this.sequences(access.expression, bindings, new Set())
    if (!paths.some(state=>state.some(group=>group.length)) && !this.knownCollection(access.expression)) return
    return paths.flatMap(state=>this.traverse(method,callback,bindings,this.indexed(state),access.expression)
      .map(step=>step.target))
  }

  /** One entry per reachable callback invocation, in the actual traversal direction. */
  private traverse(method:string, callback:ts.Expression, bindings:Bindings, elements:readonly CallTarget[],
    receiver:ts.Expression, output?:CallTarget[][]) {
    const reverse = method === 'findLast' || method === 'findLastIndex'
    const list=this.arrayIdentity(receiver)
    const shortCircuit = ['some','every','find','findIndex','findLast','findLastIndex'].includes(method)
    const steps: {target:CallTarget; element:CallTarget; result:boolean|undefined}[] = []
    for (const target of this.resolve(callback, bindings)) {
      const [parameter,index] = target.declaration.parameters.filter(p=>
        !ts.isIdentifier(p.name) || p.name.text !== 'this')
      const body = target.declaration.body
      const last = body && ts.isBlock(body) ? body.statements.at(-1) : body
      const predicate = last && ts.isReturnStatement(last) ? last.expression : last
      if (shortCircuit && predicate && ts.isExpression(predicate) &&
          this.conditions.evaluate(predicate)===undefined) {
        const fact=this.conditions.test(predicate)
        if (fact) {
          for (const value of [true,false])
            steps.push(...this.conditions.assuming(fact.symbol,value,()=>this.traverse(method,callback,bindings,elements,receiver)))
          return steps
        }
      }
      const slots=this.slots(elements)
      const limit=slots.length
      const update=this.editor(list,bindings,new Set([list]))
      for (let cursor=0;cursor<limit;cursor++) {
        const position=reverse?limit-1-cursor:cursor
        const group=slots[position]
        if (!group?.length) continue
        let stop=shortCircuit
        for (const element of group) {
          const scope = new Map(target.bindings)
          if (parameter) scope.set(parameter,[element])
          const test = (expression:ts.Expression) =>
            this.matches(expression,scope,new Set(),index,element.entryKey ?? position,parameter,undefined)
          const result = predicate && ts.isExpression(predicate) ? test(predicate) : undefined
          steps.push({target:{...target,bindings:scope,test},element,result})
          if (body && group.length===1) this.applyBody(body,slots,update,test)
          if (result !== (method !== 'every')) stop=false
        }
        if (stop) break
      }
      if (output) output.splice(0,output.length,...slots)
    }
    return steps
  }

  private shorthand(
    property: ts.ShorthandPropertyAssignment,
    bindings: Bindings,
    seen: Set<ts.Expression>,
  ): readonly CallTarget[] {
    const local = this.checker.getShorthandAssignmentValueSymbol(property)?.valueDeclaration
    if (!local) return []
    if (ts.isVariableDeclaration(local) && local.initializer)
      return this.resolve(local.initializer, bindings, new Set(seen))
    if (ts.isFunctionDeclaration(local)) return [{declaration: local, bindings}]
    return bindings.get(local) ?? []
  }

  public receiverBindings(receiver: ts.Expression, caller: Bindings): Bindings {
    const value = this.signatures.value(receiver)
    if (value.kind === ts.SyntaxKind.ThisKeyword || value.kind === ts.SyntaxKind.SuperKeyword) return caller
    const bindings: Bindings = new Map()
    if (!ts.isNewExpression(value)) return bindings
    const signature = this.checker.getResolvedSignature(value)?.declaration
    if (!signature || !ts.isConstructorDeclaration(signature)) return bindings
    const declaration = this.implementation(signature)
    if (!declaration) return bindings
    return this.bind({declaration, bindings}, value.arguments ?? [], caller, new Set([value]))
  }

  public resolve(
    expression: ts.Expression,
    bindings: Bindings,
    seen = new Set<ts.Expression>(),
  ): readonly CallTarget[] {
    const value = Expression.memberExpression(expression)
    if (seen.has(value)) return []
    seen.add(value)
    if (ts.isBinaryExpression(value) && value.operatorToken.kind===ts.SyntaxKind.CommaToken)
      return this.resolve(value.right,bindings,seen)
    if (ts.isConditionalExpression(value)) {
      const truth=this.conditions.evaluate(value.condition)
      if (truth!==undefined) return this.resolve(truth?value.whenTrue:value.whenFalse,bindings,seen)
      return [...this.resolve(value.whenTrue, bindings, seen), ...this.resolve(value.whenFalse, bindings, seen)]
    }
    if (ts.isBinaryExpression(value) && value.operatorToken.kind===ts.SyntaxKind.QuestionQuestionToken) {
      const input=Expression.memberExpression(value.left)
      const fallback=()=>this.resolve(value.right,bindings,new Set(seen))
      if (ts.isElementAccessExpression(input)) {
        const index=Expression.number(input.argumentExpression,this.checker)
        if (index!==undefined) return this.sequences(input.expression,bindings,new Set(seen)).flatMap(state=>{
          const group=state[index]
          return group?.length ? group : fallback()
        })
      }
      if (ts.isCallExpression(input) && ts.isPropertyAccessExpression(input.expression) &&
          ['pop','shift','at','find','findLast'].includes(input.expression.name.text) && this.arrayMethod(input)) {
        const stored=this.returnedElements.get(input)
        const paths=stored?[stored]:this.arrayResult(input,input.expression,bindings,new Set(seen))
        return paths.flatMap(state=>{
          const targets=state.flat()
          return targets.length ? targets : fallback()
        })
      }
      const left=this.resolve(value.left,bindings,seen)
      if (left.length) return left
      return this.resolve(value.right,bindings,seen)
    }
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value))
      return [{ declaration: value, bindings }]

    if (ts.isElementAccessExpression(value)) {
      const elements = this.elements(value.expression, bindings, new Set(seen))
      if (!elements.length && this.knownSelection(value)) return []
      if (elements.length) {
        const index = Expression.number(value.argumentExpression,this.checker)
        return index===undefined ? elements : elements.filter(item => item.elementIndex === index)
      }
    }
    if (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) {
      const results = this.memberTargets(value, value.expression, this.signatures.members(value), bindings, seen)
      if (results.length) return results
    }
    const symbol = this.checker.getSymbolAtLocation(value)
    const declaration = symbol && (symbol.flags & ts.SymbolFlags.Alias
      ? this.checker.getAliasedSymbol(symbol) : symbol).valueDeclaration
    if (declaration) {
      const selected=bindings.get(declaration)
      if (selected) return selected
      if (ts.isParameter(declaration)) return bindings.get(declaration) ?? []
      if (ts.isBindingElement(declaration)) {
        const bound = bindings.get(declaration)
        if (bound) return bound
        const pattern = declaration.parent
        const owner = pattern.parent
        if (ts.isVariableDeclaration(owner) && ts.isVariableDeclarationList(owner.parent) &&
            ts.isForOfStatement(owner.parent.parent))
          return this.entryValues(declaration,owner.parent.parent,value,bindings,seen)
        if (ts.isVariableDeclaration(owner) && owner.initializer) {
          const receiver = this.signatures.value(owner.initializer)
          const name = declaration.propertyName ?? declaration.name
          const key = ts.isArrayBindingPattern(pattern) ? String(pattern.elements.indexOf(declaration)) :
            ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : undefined
          if (key !== undefined) {
            if (ts.isArrayBindingPattern(pattern))
              return this.destructure(this.sequences(owner.initializer,bindings,seen),declaration,Number(key),bindings,seen)
            const symbol = this.checker.getTypeAtLocation(receiver).getProperty(key)
            const targets = this.memberTargets(value, receiver, this.signatures.declarations(symbol), bindings, seen)
            if (declaration.initializer && this.usesDefault(declaration,bindings))
              return [...targets,...this.resolve(declaration.initializer,bindings,new Set(seen))]
            if (targets.length) return targets
          }
        }
        return declaration.initializer ? this.resolve(declaration.initializer, bindings, seen) : []
      }
      if (ts.isVariableDeclaration(declaration) && ts.isVariableDeclarationList(declaration.parent) &&
          ts.isForOfStatement(declaration.parent.parent)) {
        return this.loopElements(declaration.parent.parent,bindings,seen,value)
      }
      if (ts.isVariableDeclaration(declaration))
        return this.signatures.valuesAt(declaration, value).flatMap(input => this.resolve(input, bindings, seen))
      if (ts.isPropertyAssignment(declaration))
        return this.resolve(declaration.initializer, bindings, seen)
      if (!ts.isAccessor(declaration)) {
        const implementation = this.implementation(declaration)
        if (implementation) return [{ declaration: implementation, bindings }]
      }
    }
    if (ts.isCallExpression(value)) {
      const storedResult=this.returnedElements.get(value)
      if (storedResult) return storedResult.flat()
      if (ts.isPropertyAccessExpression(value.expression) &&
          ['pop','shift','at','find','findLast'].includes(value.expression.name.text) && this.arrayMethod(value))
        return this.arrayResult(value,value.expression,bindings,seen).flat(2)
      const stored = this.mapValue(value, bindings, seen)
      if (stored) return stored
      const member = this.functionMember(value)
      if (member?.name.text === 'bind')
        return this.resolve(member.expression, bindings, seen).map(target =>
          ({...target, bindingSite:value, bound: [...(target.bound ?? []), ...value.arguments.slice(1)]}))
      const results: CallTarget[] = []
      for (const target of this.resolve(value.expression, bindings, seen)) {
        const body = target.declaration.body
        if (!body) continue
        const captured = this.bind(target, value.arguments, bindings, seen)
        const returned=this.atInvocation(body,value,()=>this.conditions.withArguments(target.declaration,value.arguments,()=>
          this.returned(body,captured,seen)))
        for (const item of returned) {
          const allocation=item.bindingSite ?? item.declaration
          const local=allocation.getSourceFile()===body.getSourceFile() &&
            body.pos<=allocation.pos && allocation.end<=body.end
          results.push(local?{...item,creation:value}:item)
        }
      }
      return results
    }
    const targets: CallTarget[] = []
    for (const signature of this.checker.getTypeAtLocation(value).getCallSignatures()) {
      const implementation = signature.declaration && this.implementation(signature.declaration)
      if (implementation && !ts.isAccessor(implementation)) targets.push({declaration: implementation, bindings})
      else if (signature.declaration && ts.isCallSignatureDeclaration(signature.declaration))
        for (const candidate of this.signatures.resolve(signature.declaration)) {
          const fn = this.implementation(candidate)
          if (fn) targets.push({declaration: fn, bindings})
        }
    }
    return targets
  }

  private memberTargets(
    use: ts.Expression,
    receiver: ts.Expression,
    members: readonly ts.Declaration[],
    bindings: Bindings,
    seen: Set<ts.Expression>,
  ): CallTarget[] {
    const results: CallTarget[] = []
    const scope = this.receiverBindings(receiver, bindings)
    for (const member of members) {
      const bound = scope.get(member) ?? bindings.get(member)
      if (bound) results.push(...bound)
      else if (ts.isPropertyDeclaration(member)) {
        for (const input of this.signatures.valuesAt(member, use))
          results.push(...this.resolve(input, scope, seen))
      } else if (ts.isPropertyAssignment(member)) {
        results.push(...this.resolve(member.initializer, bindings, seen))
      } else if (ts.isShorthandPropertyAssignment(member)) {
        results.push(...this.shorthand(member, bindings, seen))
      } else if (ts.isGetAccessorDeclaration(member) && member.body) {
        results.push(...this.returned(member.body, scope, seen))
      } else {
        const declaration = this.implementation(member)
        if (declaration && !ts.isSetAccessorDeclaration(declaration) &&
            !results.some(target => target.declaration === declaration))
          results.push({declaration, bindings: ts.isClassLike(declaration.parent) ? scope : bindings})
      }
    }
    return results
  }

  private returned(body: ts.ConciseBody, captured: Bindings, seen: Set<ts.Expression>): CallTarget[] {
    const results: CallTarget[] = []
    this.returns(body,input=>results.push(...this.resolve(input,captured,new Set(seen))))
    return results
  }

  private returns(body:ts.ConciseBody,read:(value:ts.Expression)=>void):void {
    if (!ts.isBlock(body)) return read(body)
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) return
      if (!ts.isReturnStatement(node)) return ts.forEachChild(node,visit)
      const value=node.expression
      if (!value) return
      const guards=this.conditions.required(node,body)
      const branch=(index:number):void=>{
        const guard=guards[index]
        if (!guard) return read(value)
        const known=this.conditions.evaluate(guard.condition)
        if (known===undefined || known===guard.truth)
          this.conditions.when(guard.condition,guard.truth,()=>branch(index+1))
      }
      branch(0)
    }
    visit(body)
  }
}
