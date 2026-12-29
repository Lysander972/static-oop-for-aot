import ts from 'typescript'
import { Expression } from './Expression.js'
import { ArrayEdit } from './ArrayEdit.js'

/** A fact is reusable only while its source has a single value. */
export class FlowConditions {
  private readonly stable = new Map<ts.Symbol, boolean>()
  private readonly known = new Map<ts.Symbol, boolean>()
  private readonly arguments = new Map<ts.Symbol,{symbol:ts.Symbol;positive:boolean}>()
  private readonly numbers = new Map<ts.Symbol,number>()

  public constructor(private readonly checker: ts.TypeChecker) {}

  /** Conditions required to reach a read, including the other side of a terminating guard. */
  public required(use: ts.Node, block: ts.Node): {condition: ts.Expression; truth: boolean}[] {
    const facts: {condition: ts.Expression; truth:boolean}[] = []
    const exits = (branch: ts.Statement): boolean => {
      const last = ts.isBlock(branch) ? branch.statements.at(-1) : branch
      return !!last && (ts.isReturnStatement(last) || ts.isThrowStatement(last))
    }
    for (let child:ts.Node=use;child!==block && child.parent && !ts.isFunctionLike(child.parent);child=child.parent) {
      const parent=child.parent
      if (ts.isIfStatement(parent) && parent.expression!==child)
        facts.push({condition:parent.expression,truth:parent.thenStatement===child})
      if (!ts.isBlock(parent) && !ts.isSourceFile(parent)) continue
      for (const statement of parent.statements) {
        if (statement.end>child.pos) break
        if (!ts.isIfStatement(statement)) continue
        if (exits(statement.thenStatement)) facts.push({condition:statement.expression,truth:false})
        else if (statement.elseStatement && exits(statement.elseStatement))
          facts.push({condition:statement.expression,truth:true})
      }
    }
    return facts
  }

  public test(expression: ts.Expression): {symbol: ts.Symbol; positive: boolean} | undefined {
    let node = Expression.memberExpression(expression)
    let positive = true
    const seen = new Set<ts.Node>()
    while (!seen.has(node)) {
      seen.add(node)
      if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
        positive = !positive
        node = Expression.memberExpression(node.operand)
        continue
      }
      if (!ts.isIdentifier(node)) return
      const symbol = this.checker.getSymbolAtLocation(node)
      const declaration = symbol?.valueDeclaration
      if (!symbol || !declaration) return
      if (ts.isVariableDeclaration(declaration) && ts.isVariableDeclarationList(declaration.parent) &&
          (declaration.parent.flags & ts.NodeFlags.Const) && declaration.initializer) {
        const source = Expression.memberExpression(declaration.initializer)
        if (ts.isIdentifier(source) || ts.isPrefixUnaryExpression(source)) {
          node = source
          continue
        }
        return {symbol, positive}
      }
      if (!ts.isParameter(declaration)) return
      if (!this.stable.has(symbol)) {
        const writes = (part: ts.Node): true | undefined => {
          if (ts.isBinaryExpression(part) && part.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
              part.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
              this.checker.getSymbolAtLocation(part.left) === symbol) return true
          return ts.forEachChild(part,writes)
        }
        this.stable.set(symbol, !writes(declaration.parent))
      }
      if (this.stable.get(symbol)) {
        const actual=this.arguments.get(symbol)
        return actual ? {symbol:actual.symbol,positive:actual.positive===positive} : {symbol, positive}
      }
      return
    }
  }

  /** Reuse a stable decision across a copy, an edit and a subsequent read. */
  public collectionGuard(origin:ts.Expression,use:ts.Node,identity:(input:ts.Expression)=>ts.Expression):ts.Symbol|undefined {
    const block=ArrayEdit.block(origin)
    if (!block) return
    const uses = new Map<ts.Symbol,number>()
    const sources=new Set<ts.Expression>([origin])
    const collect=(node:ts.Node):void=>{
      if (ts.isFunctionLike(node)) return
      if (ts.isIdentifier(node)) {
        const source=identity(node)
        if (!sources.has(source) && (ts.isCallExpression(source) || ts.isArrayLiteralExpression(source))) {
          sources.add(source)
          collect(source)
        }
      }
      ts.forEachChild(node,collect)
    }
    collect(ArrayEdit.rest(origin)?.owner.initializer ?? origin)
    // A spread reads another sequence at the mutation site. Both sequences
    // must use the same branch even when the guard occurs just once.
    let combined=false
    const spreads=(node:ts.Node):void=>{
      if (ts.isFunctionLike(node) || node.pos>=use.pos) return
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
          sources.has(identity(node.expression.expression)) && node.arguments.some(ts.isSpreadElement)) {
        combined=true
        for (const arg of node.arguments) if (ts.isSpreadElement(arg)) collect(arg.expression)
      }
      ts.forEachChild(node,spreads)
    }
    for (const statement of block.statements) spreads(statement)
    const guard = (condition: ts.Expression): void => {
      const fact = this.test(condition)
      if (fact && this.evaluate(condition) === undefined)
        uses.set(fact.symbol,(uses.get(fact.symbol) ?? 0)+1)
    }
    if (ts.isConditionalExpression(origin)) guard(origin.condition)
    for (const statement of block.statements) {
      if (statement.pos >= use.pos) break
      if (ts.isVariableStatement(statement)) {
        for (const variable of statement.declarationList.declarations) {
          const init=variable.initializer
          if (init && ts.isConditionalExpression(init) &&
              (identity(init.whenTrue) === origin || identity(init.whenFalse) === origin)) {
            const choice = this.test(init.condition)
            if (choice && this.evaluate(init.condition) === undefined) uses.set(choice.symbol,2)
          }
        }
      }
      const touches = (node:ts.Node):true | undefined => {
        if (ts.isIdentifier(node) && sources.has(identity(node))) return true
        if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) return true
        return ts.forEachChild(node,touches)
      }
      if (!touches(statement)) continue
      if (ts.isIfStatement(statement)) guard(statement.expression)
      if (ts.isExpressionStatement(statement)) {
        const value=Expression.memberExpression(statement.expression)
        if (ts.isConditionalExpression(value)) guard(value.condition)
        if (ts.isBinaryExpression(value) && (value.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken ||
            value.operatorToken.kind===ts.SyntaxKind.BarBarToken)) guard(value.left)
      }
    }
    for (const [symbol,count] of uses) if (combined || count>=2) return symbol
  }

  public evaluate(expression: ts.Expression): boolean | undefined {
    if (ts.isParenthesizedExpression(expression)) return this.evaluate(expression.expression)
    if (expression.kind === ts.SyntaxKind.TrueKeyword) return true
    if (expression.kind === ts.SyntaxKind.FalseKeyword) return false
    if (ts.isConditionalExpression(expression)) {
      const value=this.evaluate(expression.condition)
      if (value!==undefined) return this.evaluate(value?expression.whenTrue:expression.whenFalse)
      const yes=this.when(expression.condition,true,()=>this.evaluate(expression.whenTrue))
      const no=this.when(expression.condition,false,()=>this.evaluate(expression.whenFalse))
      return yes===no?yes:undefined
    }
    if (ts.isPrefixUnaryExpression(expression) && expression.operator===ts.SyntaxKind.ExclamationToken) {
      const value=this.evaluate(expression.operand)
      return value===undefined?undefined:!value
    }
    if (ts.isBinaryExpression(expression)) {
      const op=expression.operatorToken.kind
      if ((op===ts.SyntaxKind.EqualsEqualsEqualsToken || op===ts.SyntaxKind.ExclamationEqualsEqualsToken) &&
          (this.checker.getTypeAtLocation(expression.left).flags & ts.TypeFlags.BooleanLike) &&
          (this.checker.getTypeAtLocation(expression.right).flags & ts.TypeFlags.BooleanLike)) {
        const left=this.evaluate(expression.left)
        const right=this.evaluate(expression.right)
        if (left!==undefined && right!==undefined) return (left===right)===(op===ts.SyntaxKind.EqualsEqualsEqualsToken)
        const a=this.test(expression.left)
        const b=this.test(expression.right)
        if (a && b && a.symbol===b.symbol) return (a.positive===b.positive)===(op===ts.SyntaxKind.EqualsEqualsEqualsToken)
      }
      if (op===ts.SyntaxKind.AmpersandAmpersandToken || op===ts.SyntaxKind.BarBarToken) {
        const stop=op===ts.SyntaxKind.BarBarToken
        const left=this.evaluate(expression.left)
        if (left===stop) return stop
        const right=this.when(expression.left,!stop,()=>this.evaluate(expression.right))
        if (right===stop) return stop
        return left===undefined ? undefined : right
      }
      const literal=(part:ts.Expression)=>{
        const symbol=this.checker.getSymbolAtLocation(part)
        return symbol && this.numbers.has(symbol)?this.numbers.get(symbol):Expression.number(part,this.checker)
      }
      const left=literal(expression.left)
      const right=literal(expression.right)
      if (left!==undefined && right!==undefined)
        return FlowConditions.compare(left,right,expression.operatorToken.kind)
    }
    const fact = this.test(expression)
    if (!fact) return
    const value = this.known.get(fact.symbol)
    return value === undefined ? undefined : value === fact.positive
  }

  public when<T>(condition:ts.Expression,truth:boolean,run:()=>T):T {
    const fact=this.test(condition)
    if (fact) return this.assuming(fact.symbol,fact.positive===truth,run)
    const expression=Expression.memberExpression(condition)
    if (ts.isBinaryExpression(expression) &&
        expression.operatorToken.kind===(truth?ts.SyntaxKind.AmpersandAmpersandToken:ts.SyntaxKind.BarBarToken))
      return this.when(expression.left,truth,()=>this.when(expression.right,truth,run))
    return run()
  }

  public atUse<T>(use:ts.Node,run:()=>T):T {
    const required=this.required(use,use.getSourceFile())
    const apply=(index:number):T=>{
      const guard=required[index]
      if (!guard) return run()
      return this.when(guard.condition,guard.truth,()=>apply(index+1))
    }
    return apply(0)
  }

  public mayBeUndefined(argument:ts.Expression|undefined):boolean {
    if (!argument) return true
    const type=this.checker.getTypeAtLocation(this.select(argument))
    return (type.isUnion()?type.types:[type]).some(part=>
      (part.flags & (ts.TypeFlags.Undefined|ts.TypeFlags.Void))!==0)
  }

  public withArguments<T>(fn:ts.FunctionLikeDeclaration,args:readonly ts.Expression[],run:()=>T):T {
    const parameters=fn.parameters.filter(p=>!ts.isIdentifier(p.name)||p.name.text!=='this')
    const apply=(index:number):T=>{
      for (let i=index;i<parameters.length;i++) {
        const parameter=parameters[i]
        if (!parameter || !ts.isIdentifier(parameter.name)) continue
        const arg=args[i] ?? parameter.initializer
        if (!arg || !(this.checker.getTypeAtLocation(parameter.name).flags & ts.TypeFlags.BooleanLike)) continue
        const value=this.evaluate(arg)
        const fact=this.test(parameter.name)
        if (value!==undefined && fact) return this.assuming(fact.symbol,value,()=>apply(i+1))
        const origin=this.test(arg)
        if (fact && origin && origin.symbol!==fact.symbol) {
          this.arguments.set(fact.symbol,origin)
          try { return apply(i+1) } finally { this.arguments.delete(fact.symbol) }
        }
      }
      return run()
    }
    return apply(0)
  }

  public assuming<T>(symbol: ts.Symbol, value: boolean, run: () => T): T {
    const old = this.known.get(symbol)
    this.known.set(symbol,value)
    try {
      return run()
    } finally {
      if (old === undefined) this.known.delete(symbol)
      else this.known.set(symbol,old)
    }
  }

  public static compare(a:number,b:number,op:ts.SyntaxKind):boolean|undefined {
    if (op===ts.SyntaxKind.EqualsEqualsEqualsToken) return a===b
    if (op===ts.SyntaxKind.ExclamationEqualsEqualsToken) return a!==b
    if (op===ts.SyntaxKind.LessThanToken) return a<b
    if (op===ts.SyntaxKind.LessThanEqualsToken) return a<=b
    if (op===ts.SyntaxKind.GreaterThanToken) return a>b
    if (op===ts.SyntaxKind.GreaterThanEqualsToken) return a>=b
  }

  public atIndex<T>(symbol:ts.Symbol|undefined,index:number,run:()=>T):T {
    if (!symbol) return run()
    const old=this.numbers.get(symbol)
    this.numbers.set(symbol,index)
    try {return run()} finally {
      if (old===undefined) this.numbers.delete(symbol)
      else this.numbers.set(symbol,old)
    }
  }

  public iterations(node: ts.ForStatement): number | undefined {
    const { initializer, condition, incrementor } = node
    if (!initializer || !ts.isVariableDeclarationList(initializer) ||
        !condition || !ts.isBinaryExpression(condition) ||
        !incrementor || !(ts.isPostfixUnaryExpression(incrementor) || ts.isPrefixUnaryExpression(incrementor)) ||
        incrementor.operator !== ts.SyntaxKind.PlusPlusToken) return
    const counter = initializer.declarations[0]
    if (!counter?.initializer || !ts.isNumericLiteral(counter.initializer) ||
        !ts.isNumericLiteral(condition.right) ||
        this.checker.getSymbolAtLocation(condition.left)?.valueDeclaration !== counter ||
        this.checker.getSymbolAtLocation(incrementor.operand)?.valueDeclaration !== counter) return
    const comparison = condition.operatorToken.kind
    if (comparison !== ts.SyntaxKind.LessThanToken && comparison !== ts.SyntaxKind.LessThanEqualsToken) return
    return Math.max(0, Number(condition.right.text) - Number(counter.initializer.text) +
      (comparison === ts.SyntaxKind.LessThanEqualsToken ? 1 : 0))
  }

  public select(expression: ts.Expression): ts.Expression {
    let value = Expression.constant(expression, this.checker)
    while (ts.isConditionalExpression(value)) {
      const test = this.evaluate(value.condition)
      if (test === undefined) break
      value = Expression.constant(test ? value.whenTrue : value.whenFalse, this.checker)
    }
    return value
  }
}
