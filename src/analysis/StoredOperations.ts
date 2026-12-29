import ts from 'typescript'
import { ArrayEdit } from './ArrayEdit.js'
import { Expression } from './Expression.js'
import { FlowConditions } from './FlowConditions.js'

/** Resolve a local container at the point where a stored operation is read. */
export class StoredOperations {
  private constructor() {}

  public static destructure(input:ts.Expression,binding:ts.BindingElement,use:ts.Node,checker:ts.TypeChecker) {
    const conditions=new FlowConditions(checker)
    const index=binding.parent.elements.indexOf(binding)
    return conditions.atUse(use,()=>{
      const paths=StoredOperations.paths(input,input,checker,new Set(),conditions)
      return paths?.flatMap(state=>{
        const item=state[index]
        const selected=item?[item]:[]
        if (binding.initializer && conditions.mayBeUndefined(item)) selected.push(binding.initializer)
        return selected
      })
    })
  }

  public static read(receiver:ts.Expression, use:ts.Node, checker:ts.TypeChecker,
    selector?:ts.Expression, end?:'pop'|'shift'):readonly ts.Expression[] | undefined {
    const paths=StoredOperations.paths(receiver,use,checker,new Set(),new FlowConditions(checker),selector)
    if (!paths) return
    const type=checker.getTypeAtLocation(receiver)
    if (!checker.isArrayType(type) && !checker.isTupleType(type)) return paths.flat()
    const index=end==='pop'?-1:end==='shift'?0:selector && Expression.number(selector,checker)
    if (index===undefined) return paths.flat()
    return paths.flatMap(state=>{
      const item=state.at(index)
      return item?[item]:[]
    })
  }

  private static paths(receiver:ts.Expression,use:ts.Node,checker:ts.TypeChecker,
    seen:Set<ts.Expression>,conditions:FlowConditions,selector?:ts.Expression):ts.Expression[][] | undefined {
    const identity=(input:ts.Expression)=>ArrayEdit.storage(Expression.constant(input,checker),checker)
    const value=identity(receiver)
    if (seen.has(value)) return
    const guard=conditions.collectionGuard(value,use,identity)
    if (guard) return [false,true].flatMap(flag=>conditions.assuming(guard,flag,()=>
      StoredOperations.paths(receiver,use,checker,new Set(seen),conditions,selector) ?? []))
    seen.add(value)
    const read=(input:ts.Expression,site:ts.Node)=>StoredOperations.paths(input,site,checker,new Set(seen),conditions)
    if (ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression) &&
        ['entries','values'].includes(value.expression.name.text))
      return read(value.expression.expression,use)
    const key = (input:ts.Expression) => {
      const item=Expression.constant(input,checker)
      const type=checker.getTypeAtLocation(item)
      if (type.isNumberLiteral()||type.isStringLiteral()) return type.value
      return checker.getSymbolAtLocation(item) ?? item
    }
    let paths:ts.Expression[][]=[[]]
    const entries=new Map<ReturnType<typeof key>,ts.Expression>()
    const type=checker.getTypeAtLocation(value)
    const isArray=checker.isArrayType(type) || checker.isTupleType(type)
    const append=(item:ts.Expression,spread:boolean):boolean=>{
      if (!spread) {
        for (const state of paths) state.push(item)
        return true
      }
      const suffixes=read(item,item)
      if (!suffixes) return false
      paths=paths.flatMap(state=>suffixes.map(suffix=>state.concat(suffix)))
      return true
    }
    const rest=ArrayEdit.rest(value)
    if (rest?.owner.initializer) {
      const source=read(rest.owner.initializer,rest.owner.initializer)
      if (!source) return
      paths=source.map(state=>state.slice(rest.offset))
    } else if (ts.isArrayLiteralExpression(value)) {
      for (const item of value.elements)
        if (!(ts.isSpreadElement(item)?append(item.expression,true):append(item,false))) return
    } else if (isArray && ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression)) {
      const access=value.expression
      const method=access.name.text
      const from=method==='from' && checker.getTypeAtLocation(access.expression).getSymbol()?.name==='ArrayConstructor'
      const input=from?value.arguments[0]:access.expression
      if (!input || (from && value.arguments[1])) return
      const source=read(input,value)
      if (!source) return
      paths=source
      if (method==='slice' || method==='splice') {
        paths=paths.map(state=>{
          const edit=method==='slice'?ArrayEdit.slice(value,state.length,checker):ArrayEdit.read(value,state.length,checker)
          return edit?state.slice(edit.start,edit.start+edit.removed):state
        })
      } else if (method==='concat') {
        for (const item of value.arguments) {
          const itemType=checker.getTypeAtLocation(item)
          if (!append(item,checker.isArrayType(itemType)||checker.isTupleType(itemType))) return
        }
      } else if (method==='toReversed') {
        for (const state of paths) state.reverse()
      } else if (!from) {
        for (const state of paths)
          if (!ArrayEdit.reorder(method,value.arguments,checker,state,arg=>arg)) return
      }
    } else if (ts.isNewExpression(value) && type.getSymbol()?.name==='Map') {
      const first=value.arguments?.[0]
      const initial=first && Expression.constant(first,checker)
      if (initial && ts.isArrayLiteralExpression(initial)) {
        for (const item of initial.elements) {
          if (ts.isArrayLiteralExpression(item) && item.elements[0] && item.elements[1])
            entries.set(key(item.elements[0]),item.elements[1])
        }
      }
    } else return

    const same=(input:ts.Expression)=>identity(input)===value
    const edit = (op:ts.Expression,state:ts.Expression[],map:Map<ReturnType<typeof key>,ts.Expression>,
      spreads:Map<ts.SpreadElement,ts.Expression[]>):void=>{
      if (ts.isBinaryExpression(op) && op.operatorToken.kind===ts.SyntaxKind.EqualsToken) {
        if (ts.isElementAccessExpression(op.left) && same(op.left.expression)) {
          const index=Expression.number(op.left.argumentExpression,checker)
          if (index!==undefined) state.splice(index,1,op.right)
        }
        if (ts.isPropertyAccessExpression(op.left) && op.left.name.text==='length' && same(op.left.expression)) {
          const size=Expression.number(op.right,checker)
          if (size!==undefined) state.splice(size)
        }
      }
      if (!ts.isCallExpression(op) || !ts.isPropertyAccessExpression(op.expression) || !same(op.expression.expression)) return
      const method=op.expression.name.text
      if (isArray) {
        const change=ArrayEdit.read(op,state.length,checker)
        if (change) {
          const inserted=change.inserted.flatMap(item=>ts.isSpreadElement(item)?spreads.get(item) ?? []:[item])
          const removed=state.splice(change.start,change.removed,...inserted)
          if (ts.isSpreadElement(op.parent)) spreads.set(op.parent,removed)
        }
        else ArrayEdit.reorder(method,op.arguments,checker,state,arg=>arg)
      } else {
        if (method==='clear') map.clear()
        const name=op.arguments[0]
        if (!name) return
        if (method==='delete') map.delete(key(name))
        if (method==='set' && op.arguments[1]) map.set(key(name),op.arguments[1])
      }
    }
    const select=(array:ts.Expression[],map:Map<ReturnType<typeof key>,ts.Expression>):ts.Expression[]=>{
      if (isArray) return array
      if (!selector) return [...map.values()]
      const item=map.get(key(selector))
      return item?[item]:[]
    }
    const block=ArrayEdit.block(value)
    if (!block) return paths.map(state=>select(state,entries))
    const required=conditions.required(use,block)
    for (const {condition,truth} of required) {
      const known=conditions.evaluate(condition)
      if (known!==undefined && known!==truth) return []
    }
    const visit=(statements:readonly ts.Node[],state:ts.Expression[],
      map:Map<ReturnType<typeof key>,ts.Expression>):ts.Expression[][]=>{
      for (let i=0;i<statements.length;i++) {
        const statement=statements[i]
        if (!statement || statement.pos>=use.pos) break
        if (statement.end<=value.end) continue
        if (ts.isBlock(statement))
          return visit([...statement.statements,...statements.slice(i+1)],state,map)
        if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) {
          if (statement.end<=use.pos) return []
          break
        }
        const node=ts.isExpressionStatement(statement)?Expression.memberExpression(statement.expression):statement
        if (ts.isIfStatement(node) || ts.isConditionalExpression(node) || (ts.isBinaryExpression(node) &&
            (node.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken ||
             node.operatorToken.kind===ts.SyntaxKind.BarBarToken))) {
          const condition=ts.isIfStatement(node)?node.expression:ts.isConditionalExpression(node)?node.condition:node.left
          const yes=ts.isIfStatement(node)?node.thenStatement:ts.isConditionalExpression(node)?node.whenTrue:
            node.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken?node.right:undefined
          const no=ts.isIfStatement(node)?node.elseStatement:ts.isConditionalExpression(node)?node.whenFalse:
            node.operatorToken.kind===ts.SyntaxKind.BarBarToken?node.right:undefined
          const fact=conditions.test(condition)
          const known=conditions.evaluate(condition)
          const branch=(truth:boolean)=>{
            const arm=truth?yes:no
            const tail=statements.slice(i+1)
            return visit(arm?[arm,...tail]:tail,state.slice(),new Map(map))
          }
          if (statement.end>use.pos) {
            if (yes && yes.pos<=use.pos && use.end<=yes.end) return branch(true)
            if (no && no.pos<=use.pos && use.end<=no.end) return branch(false)
            break
          }
          if (known!==undefined) return branch(known)
          if (fact) {
            for (const guard of required) {
              const atUse=conditions.test(guard.condition)
              if (atUse?.symbol===fact.symbol) return branch((atUse.positive===guard.truth)===fact.positive)
            }
            return [false,true].flatMap(yes=>conditions.assuming(fact.symbol,yes===fact.positive,()=>branch(yes)))
          }
          return [...branch(false),...branch(true)]
        }
        if (ts.isExpression(node) || ts.isVariableStatement(node)) {
          const spreads=new Map<ts.SpreadElement,ts.Expression[]>()
          const apply=(child:ts.Node):void=>{
            if (ts.isFunctionLike(child) || child.pos>=use.pos) return
            ts.forEachChild(child,apply)
            if (child.end>use.pos) return
            if (ts.isSpreadElement(child) && !spreads.has(child) && ts.isCallExpression(child.parent) &&
                ts.isPropertyAccessExpression(child.parent.expression) && same(child.parent.expression.expression)) {
              const items=same(child.expression)?state.slice():
                StoredOperations.paths(child.expression,child,checker,new Set(),conditions)?.flat()
              if (items) spreads.set(child,items)
            }
            if (ts.isCallExpression(child) || ts.isBinaryExpression(child)) edit(child,state,map,spreads)
          }
          apply(node)
        }
      }
      return [select(state,map)]
    }
    return paths.flatMap(state=>visit(block.statements,state,entries))
  }
}
