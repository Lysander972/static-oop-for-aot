import ts from 'typescript'
import { Expression } from '../analysis/Expression.js'
import { ArrayEdit } from '../analysis/ArrayEdit.js'
import { FlowConditions } from '../analysis/FlowConditions.js'

type Lengths = Map<ts.Expression, number>

/** Track the shortest reachable dense prefix. A write must be valid on every incoming path. */
export class ArrayLengths {
  private readonly active = new Set<ts.Node>()
  private readonly reported = new Set<ts.Node>()
  private readonly conditions: FlowConditions
  private readonly parameters = new Map<ts.Symbol, ts.Expression>()

  public constructor(
    private readonly checker: ts.TypeChecker,
    private readonly report: (position: number, message: string) => void,
  ) {
    this.conditions = new FlowConditions(checker)
  }

  public check(source: ts.SourceFile): void {
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node) && 'body' in node && node.body)
        this.walk(node.body, new Map())
      ts.forEachChild(node, visit)
    }
    this.walk(source, new Map())
    visit(source)
  }

  private branch(left: ts.Node, right: ts.Node | undefined, lengths: Lengths): boolean {
    const first = new Map(lengths)
    const second = new Map(lengths)
    const liveFirst = this.walk(left, first)
    const liveSecond = !right || this.walk(right, second)
    for (const array of lengths.keys()) {
      const a = liveFirst ? first.get(array) : second.get(array)
      const b = liveSecond ? second.get(array) : first.get(array)
      if (a === undefined || b === undefined) lengths.delete(array)
      else lengths.set(array, Math.min(a, b))
    }
    return liveFirst || liveSecond
  }

  private array(expression: ts.Expression): ts.Expression {
    const value = ArrayEdit.reference(this.conditions.select(expression),this.checker)
    if (!ts.isIdentifier(value)) return value
    const symbol = this.checker.getSymbolAtLocation(value)
    return (symbol && this.parameters.get(symbol)) ?? ArrayEdit.storage(value,this.checker)
  }

  private selection(node: ts.SwitchStatement, lengths: Lengths): boolean {
    this.walk(node.expression, lengths)
    const clauses = node.caseBlock.clauses
    const exits: Lengths[] = clauses.some(ts.isDefaultClause) ? [] : [new Map(lengths)]
    let flow: Lengths | undefined
    for (const clause of clauses) {
      if (flow) this.join(flow, [new Map(flow), lengths])
      else flow = new Map(lengths)
      for (const statement of clause.statements) {
        if (ts.isBreakStatement(statement)) {
          exits.push(flow)
          flow = undefined
          break
        }
        if (!this.walk(statement, flow)) {
          flow = undefined
          break
        }
      }
    }
    if (flow) exits.push(flow)
    if (exits.length) this.join(lengths, exits)
    return exits.length > 0
  }

  private join(lengths: Lengths, paths: readonly Lengths[]): void {
    for (const array of lengths.keys()) {
      let min = Infinity
      for (const path of paths) {
        const size = path.get(array)
        if (size === undefined) {
          lengths.delete(array)
          break
        }
        min = Math.min(min, size)
      }
      if (lengths.has(array)) lengths.set(array, min)
    }
  }


  private visitElements(list:ts.Expression,body:ts.ConciseBody,method:string,
    index:ts.Symbol|undefined,lengths:Lengths):void {
    const initial=lengths.get(list)
    if (initial===undefined) return
    const reverse=method==='findLast'||method==='findLastIndex'
    const short=['some','every','find','findLast','findIndex','findLastIndex'].includes(method)
    const stopStates:Lengths[]=[]
    const dynamic=method==='forOf'
    const last=ts.isBlock(body)?body.statements.at(-1):body
    const predicate=last && ts.isReturnStatement(last)?last.expression:last
    for(let cursor=0;cursor<(dynamic?lengths.get(list)??0:initial);cursor++){
      const position=reverse?initial-1-cursor:cursor
      const size=lengths.get(list)
      if (size===undefined || position>=size) continue
      const stop=this.conditions.atIndex(index,position,()=>{
        if (ts.isBlock(body)) {
          for(const child of body.statements){
            if (ts.isBreakStatement(child)) return true
            if (ts.isContinueStatement(child) || !this.walk(child,lengths)) break
          }
        } else this.walk(body,lengths)
        if (!short || !predicate || !ts.isExpression(predicate)) return false
        const result=this.conditions.evaluate(predicate)
        if (result===undefined) stopStates.push(new Map(lengths))
        return result===(method!=='every')
      })
      if (stop) break
      if (dynamic && cursor>=initial && (lengths.get(list)??0)>size) {
        lengths.delete(list)
        break
      }
    }
    if (stopStates.length) this.join(lengths,[...stopStates,new Map(lengths)])
  }

  private repeat(statement: ts.Statement, lengths: Lengths, count?: number, counter?:ts.Symbol, start=0): void {
    if (count === 0) return
    const before = new Map(lengths)
    const next = new Map(lengths)
    const body = ts.isBlock(statement) ? statement.statements : [statement]
    // One pass composes to max(floor, size + delta). The floor captures empty pops.
    const shifts = new Map<ts.Expression, {floor:number; delta:number}>()
    const additive = body.every(child => {
      if (!ts.isExpressionStatement(child) || !ts.isCallExpression(child.expression)) return false
      const method = child.expression.expression
      if (!ts.isPropertyAccessExpression(method) ||
          !['push','pop','shift','unshift'].includes(method.name.text) ||
          !child.expression.arguments.every(arg=>ts.isLiteralExpression(arg)||ts.isIdentifier(arg))) return false
      const array=this.array(method.expression)
      if (!lengths.has(array)) return false
      const change=shifts.get(array) ?? {floor:0,delta:0}
      const delta=['pop','shift'].includes(method.name.text)?-1:child.expression.arguments.length
      change.floor=Math.max(0,change.floor+delta)
      change.delta+=delta
      shifts.set(array,change)
      return true
    })
    if (count!==undefined && additive) {
      for (const [array,{floor,delta}] of shifts) {
        const size=lengths.get(array)
        if (size!==undefined) lengths.set(array,Math.max(floor+Math.max(0,delta)*(count-1),size+delta*count))
      }
      return
    }
    if (count!==undefined) {
      for (let index=0;index<count;index++) {
        const stop=this.conditions.atIndex(counter,start+index,()=>{
          for (const part of body) {
            const truth=ts.isIfStatement(part)?this.conditions.evaluate(part.expression):undefined
            const chosen=ts.isIfStatement(part) && truth!==undefined ?
              (truth?part.thenStatement:part.elseStatement):part
            if (!chosen) continue
            if (ts.isBreakStatement(chosen)) return true
            if (ts.isContinueStatement(chosen)) return false
            if (!this.walk(chosen,lengths)) return true
          }
          return false
        })
        if (stop) break
      }
      return
    }
    let stop = false
    for (const child of body) {
      if (ts.isBreakStatement(child)) { stop = true; break }
      if (ts.isContinueStatement(child)) break
      if (!this.walk(child, next)) return
    }
    // Only fixed-size insertions and removals have a constant per-iteration delta.
    if (!additive && !stop) {
      const again = new Map(next)
      for (const child of body) if (!this.walk(child, again)) break
      for (const [array, size] of next) {
        const repeated = again.get(array)
        if (repeated === undefined) next.delete(array)
        else if (repeated === size) continue
        else next.delete(array)
      }
      this.join(lengths, [before, next])
      return
    }
    for (const [array, initial] of before) {
      const after = next.get(array)
      if (after === undefined) lengths.delete(array)
      else if (stop) lengths.set(array,Math.min(initial,after))
      else lengths.set(array, after < initial ? 0 : initial)
    }
  }

  private statements(block: ts.Block | ts.SourceFile, lengths: Lengths): boolean {
    // Split only between correlated reads of a condition. Unrelated regions merge immediately.
    const ranges = new Map<ts.Symbol,{first:number; last:number; count:number}>()
    const guarded = new Map<ts.Expression,Set<ts.Symbol>>()
    const sources = (node:ts.Node,visit:(array:ts.Expression)=>void):void=>{
      if (ts.isFunctionLike(node)) return
      if (ts.isIdentifier(node)) {
        const source=this.array(node)
        if (ts.isArrayLiteralExpression(source) || ts.isCallExpression(source)) visit(source)
      }
      ts.forEachChild(node,child=>sources(child,visit))
    }
    const statements = block.statements
    let position = 0
    const inspect = (child: ts.Node): void => {
      if (ts.isFunctionLike(child) || ts.isClassLike(child)) return
      // A longer input can yield a shorter slice. Combining arrays also requires
      // lengths from the same branch, before taking the minimum at the join.
      if ((ts.isCallExpression(child) && ts.isPropertyAccessExpression(child.expression) &&
          ['slice','concat','splice','from','map'].includes(child.expression.name.text)) ||
          (ts.isArrayLiteralExpression(child) && child.elements.some(ts.isSpreadElement))) {
        const symbols=new Set<ts.Symbol>()
        sources(child,array=>{for(const symbol of guarded.get(array) ?? []) symbols.add(symbol)})
        if (symbols.size) guarded.set(child,symbols)
        for (const symbol of symbols) {
          const range=ranges.get(symbol)
          if (range) {
            range.last=Math.max(range.last,position)
            range.count++
          }
        }
      }
      if (ts.isIfStatement(child) || ts.isConditionalExpression(child) ||
          (ts.isBinaryExpression(child) && (child.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken ||
           child.operatorToken.kind===ts.SyntaxKind.BarBarToken))) {
        const expression = ts.isIfStatement(child) ? child.expression :
          ts.isConditionalExpression(child) ? child.condition : child.left
        const fact = this.conditions.test(expression)
        if (fact && this.conditions.evaluate(expression) === undefined) {
          const range = ranges.get(fact.symbol) ?? {first:position,last:position,count:0}
          const array = ts.isConditionalExpression(child) &&
            (this.checker.isArrayType(this.checker.getTypeAtLocation(child.whenTrue)) ||
             this.checker.isArrayType(this.checker.getTypeAtLocation(child.whenFalse)))
          range.count += array ? 2 : 1
          range.last = array ? statements.length - 1 : Math.max(range.last,position)
          ranges.set(fact.symbol,range)
          sources(child,source=>{
            const symbols=guarded.get(source) ?? new Set<ts.Symbol>()
            symbols.add(fact.symbol)
            guarded.set(source,symbols)
          })
        }
      }
      ts.forEachChild(child,inspect)
    }
    for (const statement of statements) {
      inspect(statement)
      position++
    }
    const regions: {first:number; last:number; symbols:ts.Symbol[]}[] = []
    for (const [symbol,range] of ranges) {
      if (range.count < 2) continue
      const previous = regions.at(-1)
      if (!previous || range.first > previous.last)
        regions.push({first:range.first,last:range.last,symbols:[symbol]})
      else {
        previous.last = Math.max(previous.last,range.last)
        previous.symbols.push(symbol)
      }
    }
    const walkRange = (start:number,end:number,state:Lengths):boolean => {
      for (let i=start;i<end;i++) {
        const statement = statements[i]
        if (statement && !this.walk(statement,state)) return false
      }
      return true
    }
    let next = 0
    for (const region of regions) {
      if (!walkRange(next,region.first,lengths)) return false
      const run = (index:number,path:Lengths):boolean => {
        const symbol = region.symbols[index]
        if (!symbol) return walkRange(region.first,region.last+1,path)
        const paths: Lengths[] = []
        for (const value of [true,false]) {
          const branch = new Map(path)
          if (this.conditions.assuming(symbol,value,()=>run(index+1,branch))) paths.push(branch)
        }
        if (!paths.length) return false
        const first = paths[0]
        if (first) for (const [array,size] of first) path.set(array,size)
        this.join(path,paths)
        return true
      }
      if (!run(0,lengths)) return false
      next = region.last+1
    }
    return walkRange(next,statements.length,lengths)
  }

  private walk(node: ts.Node, lengths: Lengths): boolean {
    if (ts.isFunctionLike(node) || ts.isTypeNode(node)) return true
    if (ts.isBlock(node) || ts.isSourceFile(node)) return this.statements(node,lengths)
    if (ts.isIfStatement(node) || ts.isConditionalExpression(node)) {
      const condition = ts.isIfStatement(node) ? node.expression : node.condition
      const yes = ts.isIfStatement(node) ? node.thenStatement : node.whenTrue
      const no = ts.isIfStatement(node) ? node.elseStatement : node.whenFalse
      this.walk(condition, lengths)
      const test = this.conditions.evaluate(condition)
      if (test === true) return this.walk(yes, lengths)
      if (test === false) return !no || this.walk(no, lengths)
      return this.branch(yes, no, lengths)
    }
    if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken || node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) {
      this.walk(node.left, lengths)
      if (node.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken) {
        const value=this.conditions.evaluate(node.left)
        const required=node.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken
        if (value!==undefined) return value!==required || this.walk(node.right,lengths)
      }
      return this.branch(node.right, undefined, lengths)
    }
    if (ts.isSwitchStatement(node)) return this.selection(node, lengths)
    if (ts.isWhileStatement(node) && ts.isBinaryExpression(node.expression)) {
      const {left, right, operatorToken} = node.expression
      const body = ts.isBlock(node.statement) && node.statement.statements.length === 1
        ? node.statement.statements[0] : node.statement
      if (ts.isPropertyAccessExpression(left) && left.name.text === 'length' &&
          body && ts.isExpressionStatement(body) && ts.isCallExpression(body.expression) &&
          ts.isPropertyAccessExpression(body.expression.expression) &&
          ['pop','shift'].includes(body.expression.expression.name.text)) {
        const array = this.array(left.expression)
        const threshold = this.checker.getTypeAtLocation(right)
        if (ts.isArrayLiteralExpression(array) && this.array(body.expression.expression.expression) === array &&
            threshold.isNumberLiteral() && (operatorToken.kind === ts.SyntaxKind.GreaterThanToken ||
              operatorToken.kind === ts.SyntaxKind.GreaterThanEqualsToken)) {
          const size = lengths.get(array)
          const limit = operatorToken.kind === ts.SyntaxKind.GreaterThanToken ?
            Math.floor(threshold.value) : Math.ceil(threshold.value) - 1
          if (size !== undefined && limit >= 0) {
            lengths.set(array, Math.min(size,limit))
            return true
          }
        }
      }
    }
    if (ts.isForOfStatement(node) || ts.isForInStatement(node) || ts.isWhileStatement(node)) {
      this.walk(node.expression, lengths)
      const iterable = this.array(node.expression)
      if (ts.isForOfStatement(node) && lengths.has(iterable) && ts.isBlock(node.statement)) {
        const tail=node.statement.statements.at(-1)
        const increment=tail&&ts.isExpressionStatement(tail)?tail.expression:undefined
        const counter=increment && (ts.isPostfixUnaryExpression(increment)||ts.isPrefixUnaryExpression(increment)) &&
          increment.operator===ts.SyntaxKind.PlusPlusToken ? this.checker.getSymbolAtLocation(increment.operand):undefined
        const variable=counter?.valueDeclaration
        const index=variable && ts.isVariableDeclaration(variable) && variable.initializer &&
          Expression.number(variable.initializer,this.checker)===0 ? counter : undefined
        this.visitElements(iterable,node.statement,'forOf',index,lengths)
        return true
      }
      if (node.expression.kind !== ts.SyntaxKind.FalseKeyword)
        this.repeat(node.statement, lengths, ts.isForOfStatement(node) && ts.isArrayLiteralExpression(iterable)
          ? lengths.get(iterable) : undefined)
      return true
    }
    if (ts.isForStatement(node)) {
      if (node.initializer) this.walk(node.initializer, lengths)
      if (node.condition) this.walk(node.condition, lengths)
      const variable=node.initializer && ts.isVariableDeclarationList(node.initializer)
        ? node.initializer.declarations[0] : undefined
      this.repeat(node.statement, lengths, this.conditions.iterations(node),
        variable && this.checker.getSymbolAtLocation(variable.name),
        variable?.initializer && Expression.number(variable.initializer,this.checker))
      return true
    }
    ts.forEachChild(node, child => { this.walk(child, lengths) })
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isArrayBindingPattern(node.name)) {
      const last=node.name.elements.at(-1)
      if (last && ts.isBindingElement(last) && last.dotDotDotToken && ts.isIdentifier(last.name)) {
        const size=lengths.get(this.array(node.initializer))
        if (size!==undefined) lengths.set(last.name,Math.max(0,size-(node.name.elements.length-1)))
      }
    }
    if (ts.isArrayLiteralExpression(node)) {
      let size = 0
      for (const element of node.elements) {
        const width = ts.isSpreadElement(element) ? lengths.get(this.array(element.expression)) : 1
        if (width === undefined) return true
        size+=width
      }
      lengths.set(node,size)
    }
    if (ts.isCallExpression(node)) this.call(node, lengths)
    if (ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment)
      this.write(node, lengths)
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken) &&
        ts.isPropertyAccessExpression(node.operand) && node.operand.name.text === 'length' &&
        this.checker.isArrayType(this.checker.getTypeAtLocation(node.operand.expression)))
      this.resize(node.operand.expression, node, node.operator === ts.SyntaxKind.PlusPlusToken ? 1 : -1, lengths)
    return !ts.isReturnStatement(node) && !ts.isThrowStatement(node)
  }

  private call(node: ts.CallExpression, lengths: Lengths): void {
    const fn = Expression.constant(node.expression, this.checker)
    if (ts.isPropertyAccessExpression(fn)) {
      const list = this.array(fn.expression)
      if (fn.name.text === 'from' && node.arguments[0] &&
          this.checker.getTypeAtLocation(fn.expression).getSymbol()?.name === 'ArrayConstructor') {
        const size=lengths.get(this.array(node.arguments[0]))
        if (size !== undefined) lengths.set(node,size)
        return
      }
      if (lengths.has(list)) {
        const size = lengths.get(list)
        if (size !== undefined) {
          const name = fn.name.text
          if (node.arguments[0] && ['forEach','map','some','every','filter','find','findLast','findIndex','findLastIndex'].includes(name)) {
            const callback=Expression.constant(node.arguments[0],this.checker)
            if (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) {
              const param=callback.parameters[1]
              this.visitElements(list,callback.body,name,param&&this.checker.getSymbolAtLocation(param.name),lengths)
            }
          }
          const edit = ArrayEdit.read(node, size, this.checker)
          if (edit) {
            let width=0
            for (const item of edit.inserted) {
              const count=ts.isSpreadElement(item)?lengths.get(this.array(item.expression)):1
              if (count===undefined) {lengths.delete(list);return}
              width+=count
            }
            lengths.set(list, size - edit.removed + width)
            if (name === 'splice') lengths.set(node,edit.removed)
          } else if (['map','toReversed','toSorted'].includes(name))
            lengths.set(node,size)
          else if (name === 'slice') {
            const range = ArrayEdit.slice(node,size,this.checker)
            if (range) lengths.set(node,range.removed)
          } else if (name === 'concat') {
            let total=size
            for (const arg of node.arguments) {
              const type = this.checker.getTypeAtLocation(arg)
              const width = this.checker.isArrayType(type) || this.checker.isTupleType(type) ?
                lengths.get(this.array(arg)) : 1
              if (width === undefined) return
              total+=width
            }
            lengths.set(node,total)
            return
          }
          else if (name === 'splice' || name === 'push' || name === 'unshift') lengths.delete(list)
        }
      }
    }
    const args = node.arguments.map(arg => this.array(arg))
    const local = ts.isFunctionExpression(fn) || ts.isArrowFunction(fn) ? fn :
      this.checker.getResolvedSignature(node)?.declaration
    if (local && (ts.isFunctionDeclaration(local) || ts.isFunctionExpression(local) || ts.isArrowFunction(local) ||
        (ts.isMethodDeclaration(local) && args.some(arg=>lengths.has(arg)))) &&
        local.body && local.getSourceFile() === node.getSourceFile() && !this.active.has(local)) {
      this.active.add(local)
      const bound: ts.Symbol[] = []
      for (const [index, parameter] of local.parameters.entries()) {
        const argument = args[index]
        if (!argument || !lengths.has(argument)) continue
        const symbol = this.checker.getSymbolAtLocation(parameter.name)
        if (symbol) {
          bound.push(symbol)
          this.parameters.set(symbol, argument)
        }
      }
      this.walk(local.body, lengths)
      for (const symbol of bound) this.parameters.delete(symbol)
      this.active.delete(local)
      return
    }
    for (const value of args) {
      lengths.delete(value)
    }
  }

  private resize(receiver: ts.Expression, site: ts.Node, delta: number, lengths: Lengths): void {
    const list = this.array(receiver)
    const size = lengths.get(list)
    if (delta > 0 || !Number.isInteger(delta) || (size !== undefined && size + delta < 0))
      this.invalid(site)
    else if (size !== undefined) lengths.set(list, size + delta)
  }

  private write(node: ts.BinaryExpression, lengths: Lengths): void {
    const target = node.left
    if (!ts.isElementAccessExpression(target) && !ts.isPropertyAccessExpression(target)) return
    const receiver = target.expression
    if (!this.checker.isArrayType(this.checker.getTypeAtLocation(receiver))) return
    const index = ts.isElementAccessExpression(target)
    if (!index && target.name.text !== 'length') return
    const argument = index ? target.argumentExpression : node.right
    const n = Expression.number(argument,this.checker)
    const list = this.array(receiver)
    const size = lengths.get(list)
    if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        size !== undefined) {
      const input = Expression.memberExpression(argument)
      const relative = ts.isBinaryExpression(input) ? input.left : input
      if (ts.isPropertyAccessExpression(relative) && relative.name.text === 'length' &&
          this.array(relative.expression) === list) {
        if (!ts.isBinaryExpression(input)) {
          if (index) lengths.set(list, size + 1)
          return
        }
        const offset = this.checker.getTypeAtLocation(input.right)
        if (!index && offset.isNumberLiteral() &&
            (input.operatorToken.kind === ts.SyntaxKind.AsteriskToken ||
             input.operatorToken.kind === ts.SyntaxKind.SlashToken ||
             input.operatorToken.kind === ts.SyntaxKind.PercentToken)) {
          const n = offset.value
          const updated = input.operatorToken.kind === ts.SyntaxKind.AsteriskToken ? size*n :
            input.operatorToken.kind === ts.SyntaxKind.SlashToken ? size/n : size%n
          this.resize(receiver,argument,updated-size,lengths)
          return
        }
        if (offset.isNumberLiteral() && (input.operatorToken.kind === ts.SyntaxKind.PlusToken ||
            input.operatorToken.kind === ts.SyntaxKind.MinusToken)) {
          const delta = input.operatorToken.kind === ts.SyntaxKind.PlusToken ? offset.value : -offset.value
          if (!index) this.resize(receiver, argument, delta, lengths)
          else if (delta > 0 || !Number.isInteger(delta) || size + delta < 0) this.invalid(argument)
          else if (!delta) lengths.set(list, size + 1)
          return
        }
      }
    }
    if (n === undefined) {
      lengths.delete(list)
      return
    }
    const op = node.operatorToken.kind
    if (!index && (op === ts.SyntaxKind.PlusEqualsToken || op === ts.SyntaxKind.MinusEqualsToken)) {
      this.resize(receiver, argument, op === ts.SyntaxKind.PlusEqualsToken ? n : -n, lengths)
      return
    }
    if (!index && size !== undefined &&
        (op === ts.SyntaxKind.AsteriskEqualsToken || op === ts.SyntaxKind.SlashEqualsToken ||
         op === ts.SyntaxKind.PercentEqualsToken)) {
      const updated = op === ts.SyntaxKind.AsteriskEqualsToken ? size * n :
        op === ts.SyntaxKind.SlashEqualsToken ? size / n : size % n
      this.resize(receiver, argument, updated - size, lengths)
      return
    }
    if (!index && op !== ts.SyntaxKind.EqualsToken) {
      lengths.delete(list)
      return
    }
    if (!Number.isInteger(n) || n < 0 || (size !== undefined && n > size)) this.invalid(argument)
    else if (size !== undefined)
      lengths.set(list, index ? Math.max(n + 1, size) : n)
  }

  private invalid(node: ts.Node): void {
    if (this.reported.has(node)) return
    this.reported.add(node)
    this.report(node.getStart(), '数组下标和长度必须是非负整数，写入不能跳过元素。')
  }
}
