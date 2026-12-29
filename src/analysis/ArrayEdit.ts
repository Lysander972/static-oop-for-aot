import ts from 'typescript'
import { Expression } from './Expression.js'

/** Positions use the pre-mutation length, including negative splice offsets. */
export class ArrayEdit {
  /** Replay writes from the declaration that owns the array, including a chained copy. */
  public static storage(value:ts.Expression,checker:ts.TypeChecker):ts.Expression {
    if (ts.isIdentifier(value)) {
      const binding=checker.getSymbolAtLocation(value)?.valueDeclaration
      if (binding && ts.isParameter(binding) && binding.dotDotDotToken && ts.isIdentifier(binding.name))
        return binding.name
      if (binding && ts.isBindingElement(binding) && binding.dotDotDotToken &&
          ts.isArrayBindingPattern(binding.parent) && ts.isIdentifier(binding.name)) return binding.name
    }
    if (!ts.isCallExpression(value) || !ts.isVariableDeclaration(value.parent)) return value
    const source = ArrayEdit.reference(value,checker)
    if (ts.isIdentifier(source)) return ArrayEdit.storage(source,checker)
    return ts.isVariableDeclaration(source.parent) ? source : value
  }

  public static rest(value:ts.Expression) {
    const binding=value.parent
    if (!ts.isBindingElement(binding) || !binding.dotDotDotToken || binding.name!==value ||
        !ts.isArrayBindingPattern(binding.parent)) return
    const owner=binding.parent.parent
    if (ts.isVariableDeclaration(owner) || ts.isParameter(owner))
      return {owner,offset:binding.parent.elements.indexOf(binding)}
  }

  public static block(value:ts.Expression):ts.Block|ts.SourceFile|undefined {
    const owner=ArrayEdit.rest(value)?.owner ?? value.parent
    if (ts.isParameter(owner) && 'body' in owner.parent && owner.parent.body && ts.isBlock(owner.parent.body))
      return owner.parent.body
    if (!ts.isVariableDeclaration(owner)) return
    const block=owner.parent.parent.parent
    if (ts.isBlock(block) || ts.isSourceFile(block)) return block
  }

  /** Mutating methods return the receiver, whereas slice and map return a separate array. */
  public static reference(value:ts.Expression,checker:ts.TypeChecker):ts.Expression {
    let current = value
    const seen = new Set<ts.Expression>()
    while (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression) &&
           ['reverse','fill','copyWithin','sort'].includes(current.expression.name.text) && !seen.has(current)) {
      seen.add(current)
      const receiver = current.expression.expression
      const type = checker.getTypeAtLocation(receiver)
      if (!checker.isArrayType(type) && !checker.isTupleType(type)) break
      current = Expression.constant(receiver,checker)
    }
    return current
  }

  private constructor(
    public readonly start: number,
    public readonly removed: number,
    public readonly inserted: readonly ts.Expression[],
  ) {}

  /** Apply a length-preserving edit to the slots of one reachable array. */
  public static reorder<T>(method:string,args:readonly ts.Expression[],checker:ts.TypeChecker,
    state:T[],read:(input:ts.Expression)=>T):boolean {
    if (method==='reverse') state.reverse()
    else if (method==='fill' && args[0]) {
      const bounds=args.slice(1).map(arg=>Expression.number(arg,checker))
      if (bounds.some(n=>n===undefined)) return false
      state.fill(read(args[0]),bounds[0],bounds[1])
    } else if (method==='copyWithin') {
      const offsets=args.map(arg=>Expression.number(arg,checker))
      if (offsets[0]===undefined || offsets[1]===undefined || offsets.some(n=>n===undefined)) return false
      state.copyWithin(offsets[0],offsets[1],offsets[2])
    } else return false
    return true
  }

  public static slice(call: ts.CallExpression,size: number,checker:ts.TypeChecker): ArrayEdit | undefined {
    const bound = (arg:ts.Expression | undefined, omitted:number):number|undefined=>{
      if (!arg) return omitted
      const n = Expression.number(arg,checker)
      if (n === undefined) return
      const offset = Math.trunc(n)
      return offset < 0 ? Math.max(0,size+offset) : Math.min(size,offset)
    }
    const start = bound(call.arguments[0],0)
    const end = bound(call.arguments[1],size)
    if (start === undefined || end === undefined) return
    return new ArrayEdit(start, Math.max(0,end-start),[])
  }

  public static read(
    call: ts.CallExpression, size: number, checker: ts.TypeChecker,
  ): ArrayEdit | undefined {
    if (!ts.isPropertyAccessExpression(call.expression)) return
    const args = call.arguments
    if (call.expression.name.text==='splice' && args.slice(0,2).some(ts.isSpreadElement)) return
    switch (call.expression.name.text) {
      case 'push': return new ArrayEdit(size, 0, args)
      case 'unshift': return new ArrayEdit(0, 0, args)
      case 'pop': return new ArrayEdit(Math.max(0, size - 1), Math.min(1, size), [])
      case 'shift': return new ArrayEdit(0, Math.min(1, size), [])
      case 'splice': {
        if (!args[0]) return new ArrayEdit(0, 0, [])
        const offset = Expression.number(args[0],checker)
        if (offset === undefined) return
        const index = Math.trunc(offset)
        const start = index < 0 ? Math.max(size + index, 0) : Math.min(index, size)
        if (!args[1]) return new ArrayEdit(start, size - start, [])
        const count = Expression.number(args[1],checker)
        if (count === undefined) return
        return new ArrayEdit(start, Math.max(0, Math.min(size - start, Math.trunc(count))), args.slice(2))
      }
    }
  }
}
