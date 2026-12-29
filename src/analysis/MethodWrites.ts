import ts from 'typescript'
import { isPropertyReadonlyInType, isTypeReference, unionConstituents } from 'ts-api-utils'
import { Expression } from './Expression.js'
import { FlowConditions } from './FlowConditions.js'
import { StoredOperations } from './StoredOperations.js'

/** Distinguish method declarations from writable data, including function-valued fields. */
export class MethodWrites {
  private constructor() {}

  public static violates(node: ts.Node, checker: () => ts.TypeChecker): boolean {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      return MethodWrites.target(node.left, checker)
    if (ts.isDeleteExpression(node)) return MethodWrites.target(node.expression, checker)
    if (
      (ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
      ts.isExpression(node.initializer)
    )
      return MethodWrites.target(node.initializer, checker)
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    )
      return MethodWrites.target(node.operand, checker)
    if (
      ts.isCallExpression(node) &&
      (node.arguments.length > 0 || ts.isCallExpression(node.expression) || ts.isIdentifier(node.expression)) &&
      !ts.isDecorator(node.parent) &&
      MethodWrites.assign(node, checker())
    )
      return true
    return (
      ts.isExpression(node) &&
      MethodWrites.isValue(node) &&
      MethodWrites.writableView(node, checker())
    )
  }

  private static isValue(node: ts.Expression): boolean {
    const parent = node.parent
    if (
      ts.isVariableDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isPropertyAssignment(parent)
    )
      return parent.initializer === node
    if (ts.isBinaryExpression(parent))
      return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.right === node
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent))
      return parent.expression !== node && !ts.isDecorator(parent.parent)
    return (
      ts.isReturnStatement(parent) ||
      ts.isShorthandPropertyAssignment(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      (ts.isArrowFunction(parent) && parent.body === node)
    )
  }

  // Check where a method loses its identity. Later writes see only the field type.
  private static writableView(node: ts.Expression, checker: ts.TypeChecker): boolean {
    const context = checker.getContextualType(node)
    if (!context) return false
    const target = Expression.constraint(context, checker)
    if (!(target.flags & (ts.TypeFlags.Object | ts.TypeFlags.UnionOrIntersection))) return false
    const source = checker.getTypeAtLocation(node)
    const value = Expression.constant(node, checker)
    const seen = new Map<ts.Type, Set<ts.Type>>()
    return MethodWrites.exposes(source, target, checker, node, seen) ||
      (value !== node && MethodWrites.exposes(checker.getTypeAtLocation(value), target, checker, node, seen))
  }

  private static protectedMember(owner: ts.Type, field: ts.Symbol, checker: ts.TypeChecker, site: ts.Node): boolean {
    return MethodWrites.isMethod(field) || (
      field.declarations?.some(d => ts.isPropertySignature(d) || ts.isPropertyDeclaration(d) ||
        ts.isParameter(d) || ts.isGetAccessorDeclaration(d)) === true &&
      checker.getTypeOfSymbolAtLocation(field, site).getNonNullableType().getCallSignatures().length > 0 &&
      isPropertyReadonlyInType(owner, field.escapedName, checker))
  }

  private static exposes(
    source: ts.Type, target: ts.Type, checker: ts.TypeChecker, site: ts.Expression,
    visited: Map<ts.Type, Set<ts.Type>>,
  ): boolean {
    for (const value of unionConstituents(Expression.constraint(source, checker))) {
      for (const type of unionConstituents(Expression.constraint(target, checker))) {
        if (value === type || !(type.flags & ts.TypeFlags.Object) ||
            !(value.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) ||
            !checker.isTypeAssignableTo(value, type)) continue
        const seen = visited.get(value) ?? new Set<ts.Type>()
        if (seen.has(type)) continue
        seen.add(type)
        visited.set(value, seen)
        const exposes = (from: ts.Type, to: ts.Type) =>
          MethodWrites.exposes(from, to, checker, site, visited)
        for (const kind of [ts.IndexKind.Number, ts.IndexKind.String]) {
          const from = checker.getIndexTypeOfType(value, kind)
          const to = checker.getIndexTypeOfType(type, kind)
          if (from && to && exposes(from, to)) return true
        }
        for (const kind of [ts.SignatureKind.Call, ts.SignatureKind.Construct]) {
          for (const from of checker.getSignaturesOfType(value, kind))
            for (const to of checker.getSignaturesOfType(type, kind)) {
              if (exposes(from.getReturnType(), to.getReturnType())) return true
              // A caller supplies arguments in the opposite direction to the return value.
              for (const [index, param] of from.parameters.entries()) {
                const input = to.parameters[index]
                if (input && exposes(checker.getTypeOfSymbolAtLocation(input, site),
                    checker.getTypeOfSymbolAtLocation(param, site))) return true
              }
            }
        }
        if (isTypeReference(value) && isTypeReference(type) &&
            MethodWrites.libraryContainer(value) && MethodWrites.libraryContainer(type)) {
          const left = checker.getTypeArguments(value)
          const right = checker.getTypeArguments(type)
          if (left.some((arg, i) => {
            const destination = right[i]
            return destination !== undefined && exposes(arg, destination)
          })) return true
        }
        for (const field of type.getProperties()) {
          if (!field.declarations?.some(d => ts.isPropertyDeclaration(d) || ts.isPropertySignature(d) ||
            ts.isGetAccessorDeclaration(d) || ts.isMethodSignature(d) || ts.isMethodDeclaration(d))) continue
          const original = value.getProperty(field.name)
          if (!original) continue
          if (field.declarations.some(d => ts.isPropertyDeclaration(d) || ts.isPropertySignature(d)) &&
              MethodWrites.protectedMember(value, original, checker, site) &&
              !isPropertyReadonlyInType(type, field.escapedName, checker)) return true
          if (original !== field && !ts.isObjectLiteralExpression(site) &&
              !field.declarations.some(d => d.getSourceFile().isDeclarationFile &&
                (ts.isMethodDeclaration(d) || ts.isMethodSignature(d))) &&
              exposes(checker.getTypeOfSymbolAtLocation(original, site),
                checker.getTypeOfSymbolAtLocation(field, site))) return true
        }
      }
    }
    return false
  }

  // Declaration-only collections publish their element types through type arguments.
  // Following all their methods recursively instantiates fresh iterator and callback types.
  private static libraryContainer(type: ts.TypeReference): boolean {
    return type.target.getSymbol()?.declarations?.some(d => d.getSourceFile().isDeclarationFile) === true
  }

  private static target(input: ts.Expression, checker: () => ts.TypeChecker): boolean {
    const node = Expression.memberExpression(input)
    if (ts.isArrayLiteralExpression(node))
      return node.elements.some((item) => MethodWrites.target(item, checker))
    if (ts.isObjectLiteralExpression(node))
      return node.properties.some((item) =>
        ts.isPropertyAssignment(item)
          ? MethodWrites.target(item.initializer, checker)
          : ts.isSpreadAssignment(item) && MethodWrites.target(item.expression, checker),
      )
    if (ts.isSpreadElement(node)) return MethodWrites.target(node.expression, checker)
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false
    const types = checker()
    const receiver = Expression.memberExpression(node.expression)
    // The enclosing prototype reference already carries the reflection diagnostic.
    if (
      ts.isPropertyAccessExpression(receiver) &&
      receiver.name.text === 'prototype' &&
      types.getTypeAtLocation(receiver.expression).getConstructSignatures().length > 0
    )
      return false
    const owner = types.getTypeAtLocation(receiver)
    if (ts.isPropertyAccessExpression(node)) return MethodWrites.method(owner, node.name.text)
    const key = types.getTypeAtLocation(node.argumentExpression)
    return (key.isUnion() ? key.types : [key]).some((part) =>
      part.isStringLiteral() || part.isNumberLiteral()
        ? MethodWrites.method(owner, String(part.value))
        : (part.flags & ts.TypeFlags.StringLike) !== 0 &&
          owner.getProperties().some(MethodWrites.isMethod),
    )
  }

  private static isMethod(this: void, symbol: ts.Symbol): boolean {
    return (
      symbol.declarations?.some(
        (declaration) =>
          ts.isMethodSignature(declaration) ||
          (ts.isMethodDeclaration(declaration) && ts.isClassLike(declaration.parent)),
      ) === true
    )
  }

  private static method(owner: ts.Type, name: string): boolean {
    if (owner.isUnionOrIntersection())
      return owner.types.some((type) => MethodWrites.method(type, name))
    const member = owner.getProperty(name)
    return !!member && MethodWrites.isMethod(member)
  }

  private static assign(node: ts.CallExpression, checker: ts.TypeChecker): boolean {
    const call = MethodWrites.invocation(node,checker)
    const direct = MethodWrites.isAssign(call.callee,checker,new Set())
    const invalid = direct ? MethodWrites.patch(call.args,call.spread,checker) :
      MethodWrites.forwarded(node,node.arguments,checker,new Set()) ||
      MethodWrites.iteratedWrite(node,checker)
    if (!invalid) return false
    const closure=ts.findAncestor(node,ts.isFunctionLike)
    if (!closure || !(ts.isArrowFunction(closure)||ts.isFunctionExpression(closure)) ||
        !ts.isVariableDeclaration(closure.parent)) return true
    const variable=closure.parent
    const owner=ts.findAncestor(variable,ts.isFunctionLike)
    if (!owner || !('body' in owner) || !owner.body) return true
    const aliases=new Set<ts.Declaration>([variable])
    const used = (part:ts.Node):true|undefined=>{
      if (part===variable) return
      if (ts.isIdentifier(part)) {
        const local=checker.getSymbolAtLocation(part)?.valueDeclaration
        if (local && aliases.has(local)) {
          if (ts.isVariableDeclaration(part.parent) && part.parent.initializer===part) {
            aliases.add(part.parent)
            return
          }
          if (!ts.isVoidExpression(part.parent) && !ts.isTypeOfExpression(part.parent)) return true
        }
      }
      return ts.forEachChild(part,used)
    }
    return used(owner.body)===true
  }

  private static iteratedWrite(node:ts.CallExpression,checker:ts.TypeChecker):boolean {
    const access=node.expression
    const callback=node.arguments[0]
    if (!callback || !ts.isPropertyAccessExpression(access) ||
        !['forEach','map','some','every','filter','find'].includes(access.name.text)) return false
    const fn=Expression.constant(callback,checker)
    if (!(ts.isArrowFunction(fn)||ts.isFunctionExpression(fn))) return false
    const parameter=fn.parameters[0]
    if (!parameter) return false
    const visit=(part:ts.Node):true|undefined=>{
      if (ts.isFunctionLike(part)) return
      if (ts.isCallExpression(part) && checker.getSymbolAtLocation(part.expression)?.valueDeclaration===parameter) {
        for (const element of StoredOperations.read(access.expression,node,checker) ?? []) {
          const source=Expression.constant(element,checker)
          if (ts.isCallExpression(source) &&
              MethodWrites.forwarded(source,source.arguments,checker,new Set(),1)) return true
          if (MethodWrites.isAssign(element,checker,new Set()) &&
              MethodWrites.patch(part.arguments,undefined,checker)) return true
        }
      }
      return ts.forEachChild(part,visit)
    }
    return visit(fn.body)===true
  }

  private static invocation(node:ts.CallExpression,checker:ts.TypeChecker) {
    let args: readonly ts.Expression[] = node.arguments
    let spread: ts.Expression | undefined
    let callee = Expression.constant(node.expression, checker)
    if (ts.isPropertyAccessExpression(callee) && ['call', 'apply', 'bind'].includes(callee.name.text) &&
        checker.getTypeAtLocation(callee.expression).getNonNullableType().getCallSignatures().length) {
      const list = args[1]
      if (callee.name.text === 'apply') {
        spread = list
        args = []
      } else args = args.slice(1)
      callee = Expression.constant(callee.expression, checker)
    }
    const visited = new Set<ts.Node>()
    while (ts.isCallExpression(callee) && !visited.has(callee) &&
        ts.isPropertyAccessExpression(callee.expression) && callee.expression.name.text === 'bind') {
      visited.add(callee)
      args = [...callee.arguments.slice(1), ...args]
      callee = Expression.constant(callee.expression.expression, checker)
    }
    return {callee,args,spread}
  }

  // A forwarded operation is checked at the call that supplies the actual write function.
  private static forwarded(call:ts.CallExpression, args:readonly ts.Expression[], checker:ts.TypeChecker,
    active:Set<ts.Node>, depth=0, outer:ReadonlyMap<ts.Node,ts.Expression>=new Map()):boolean {
    const callee = Expression.constant(call.expression,checker)
    if (ts.isCallExpression(callee) && !active.has(callee)) {
      active.add(callee)
      const invalid = MethodWrites.forwarded(callee,callee.arguments,checker,active,depth+1,outer)
      active.delete(callee)
      return invalid
    }
    const declaration = ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)
      ? callee : checker.getResolvedSignature(call)?.declaration
    if (!declaration || !ts.isFunctionLike(declaration) || !('body' in declaration) ||
        !declaration.body || active.has(declaration)) return false
    const params = declaration.parameters.filter(p=>!ts.isIdentifier(p.name) || p.name.text !== 'this')
    const supplied = new Map(outer)
    const property = (object:ts.Expression,key:string):ts.Expression|undefined => {
      const owner = Expression.constant(object,checker)
      const field = checker.getTypeAtLocation(owner).getProperty(key)?.valueDeclaration
      if (field && (ts.isPropertyAssignment(field) || ts.isPropertyDeclaration(field))) return field.initializer
      if (field && ts.isShorthandPropertyAssignment(field)) {
        const source=checker.getShorthandAssignmentValueSymbol(field)?.valueDeclaration
        if (source && ts.isVariableDeclaration(source)) return source.initializer
      }
    }
    const unpack = (pattern:ts.ObjectBindingPattern,object:ts.Expression):void=>{
      for (const element of pattern.elements) {
        const name = element.propertyName ?? element.name
        if (!ts.isIdentifier(name)) continue
        const value = property(object,name.text)
        if (value) supplied.set(element,value)
      }
    }
    let carriesWrite = false
    for (const [i,parameter] of params.entries()) {
      const value = args[i]
      if (!value) continue
      supplied.set(parameter,value)
      if (ts.isObjectBindingPattern(parameter.name)) unpack(parameter.name,value)
      const origin = Expression.constant(value,checker)
      if (ts.isObjectLiteralExpression(origin)) {
        carriesWrite ||= origin.properties.some(field => {
          if (!field.name || !ts.isIdentifier(field.name)) return false
          const item = property(origin,field.name.text)
          return !!item && MethodWrites.isAssign(item,checker,new Set())
        })
      } else if (checker.getTypeAtLocation(value).getCallSignatures().length)
        carriesWrite ||= MethodWrites.isAssign(value,checker,new Set())
    }
    if (!carriesWrite && !outer.size) return false
    const argument = (input:ts.Expression):ts.Expression=>{
      const value=Expression.constant(input,checker)
      if (ts.isPropertyAccessExpression(value)) {
        const owner = argument(value.expression)
        return property(owner,value.name.text) ?? value
      }
      const local=checker.getSymbolAtLocation(value)?.valueDeclaration
      if (local && supplied.has(local)) return supplied.get(local) ?? value
      if (local && ts.isBindingElement(local) && ts.isObjectBindingPattern(local.parent)) {
        const source=local.parent.parent
        if (ts.isVariableDeclaration(source) && source.initializer)
          unpack(local.parent,argument(source.initializer))
        return supplied.get(local) ?? value
      }
      return value
    }
    const flow=new FlowConditions(checker)
    const truth = (input:ts.Expression):boolean|undefined=>{
      const value=argument(input)
      const result=flow.evaluate(value)
      if (result!==undefined) return result
      if (ts.isPrefixUnaryExpression(value) && value.operator===ts.SyntaxKind.ExclamationToken) {
        const result=truth(value.operand)
        return result===undefined?undefined:!result
      }
    }
    const visit = (node:ts.Node,remaining:number):boolean => {
      if (ts.isFunctionLike(node)) return false
      if (ts.isBlock(node)) {
        for (const statement of node.statements) {
          if (visit(statement,remaining)) return true
          if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) break
          if (ts.isIfStatement(statement)) {
            const result=truth(statement.expression)
            const chosen=result===true?statement.thenStatement:result===false?statement.elseStatement:undefined
            const last=chosen && ts.isBlock(chosen)?chosen.statements.at(-1):chosen
            if (last && (ts.isReturnStatement(last)||ts.isThrowStatement(last))) break
          }
        }
        return false
      }
      if (ts.isIfStatement(node)) {
        const result=truth(node.expression)
        if (result===true) return visit(node.thenStatement,remaining)
        if (result===false) return !!node.elseStatement&&visit(node.elseStatement,remaining)
      }
      if (ts.isConditionalExpression(node)) {
        const result=truth(node.condition)
        if (result!==undefined) return visit(result?node.whenTrue:node.whenFalse,remaining)
      }
      if (ts.isBinaryExpression(node) && (node.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken ||
          node.operatorToken.kind===ts.SyntaxKind.BarBarToken)) {
        if (visit(node.left,remaining)) return true
        const result=truth(node.left)
        if (result===undefined || result===(node.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken))
          return visit(node.right,remaining)
        return false
      }
      if (ts.isReturnStatement(node) && node.expression && remaining>0) {
        const result=argument(node.expression)
        if (ts.isArrowFunction(result) || ts.isFunctionExpression(result)) return visit(result.body,remaining-1)
        if (ts.isCallExpression(result))
          return MethodWrites.forwarded(result,result.arguments.map(argument),checker,active,remaining,supplied)
      }
      if (ts.isCallExpression(node)) {
        const invocation = MethodWrites.invocation(node,checker)
        const fn = argument(invocation.callee)
        const values = invocation.args.map(argument)
        const spread = invocation.spread && Expression.constant(argument(invocation.spread),checker)
        if (spread && ts.isArrayLiteralExpression(spread)) values.push(...spread.elements.map(argument))
        if (fn !== invocation.callee && MethodWrites.isAssign(fn,checker,new Set()) &&
            MethodWrites.patch(values,spread && !ts.isArrayLiteralExpression(spread) ? spread : undefined,checker)) return true
        if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) {
          if (active.has(fn)) return false
          const previous = new Map(supplied)
          for (const [i,parameter] of fn.parameters.entries()) {
            const value=values[i]
            if (value) supplied.set(parameter,value)
          }
          active.add(fn)
          const invalid=visit(fn.body,0)
          active.delete(fn)
          supplied.clear()
          for (const [key,value] of previous) supplied.set(key,value)
          if (invalid) return true
        } else if (values.some((value,i)=>value!==invocation.args[i]) &&
            MethodWrites.forwarded(node,values,checker,active)) return true
      }
      return ts.forEachChild(node,child=>visit(child,remaining) ? true : undefined) === true
    }
    active.add(declaration)
    const body=declaration.body
    const invalid = flow.atUse(call,()=>flow.withArguments(declaration,args,()=>visit(body,depth)))
    active.delete(declaration)
    return invalid
  }

  private static isAssign(expression: ts.Expression, checker: ts.TypeChecker, seen:Set<ts.Node>):boolean {
    const callee = Expression.constant(expression,checker)
    if (seen.has(callee)) return false
    seen.add(callee)
    let type = checker.getTypeAtLocation(callee)
    const binding = ts.isIdentifier(callee) && checker.getSymbolAtLocation(callee)?.valueDeclaration
    if (ts.isConditionalExpression(callee))
      return MethodWrites.isAssign(callee.whenTrue,checker,seen) || MethodWrites.isAssign(callee.whenFalse,checker,seen)
    if (ts.isPropertyAccessExpression(callee)) {
      const owner = Expression.constant(callee.expression,checker)
      const field = checker.getTypeAtLocation(owner).getProperty(callee.name.text)?.valueDeclaration
      if (field && (ts.isPropertyAssignment(field) || ts.isPropertyDeclaration(field)) && field.initializer)
        return MethodWrites.isAssign(field.initializer,checker,seen)
      if (field && ts.isShorthandPropertyAssignment(field)) {
        const variable = checker.getShorthandAssignmentValueSymbol(field)?.valueDeclaration
        if (variable && ts.isVariableDeclaration(variable) && variable.initializer)
          return MethodWrites.isAssign(variable.initializer,checker,seen)
      }
    }
    if (binding && ts.isVariableDeclaration(binding) && ts.isVariableDeclarationList(binding.parent) &&
        !(binding.parent.flags & ts.NodeFlags.Const) && ts.isVariableStatement(binding.parent.parent)) {
      const scope = binding.parent.parent.parent
      if (ts.isBlock(scope) || ts.isSourceFile(scope)) {
        const possible = binding.initializer ? [binding.initializer] : []
        const flow=new FlowConditions(checker)
        const required=flow.required(callee,scope)
        const facts=new Map<ts.Symbol,boolean>()
        for (const {condition,truth} of required) {
          const test=flow.test(condition)
          if (test) facts.set(test.symbol,test.positive===truth)
        }
        const visit = (node:ts.Node):void=>{
          if (node.end <= binding.end || node.pos >= callee.pos || ts.isFunctionLike(node)) return
          if (ts.isBinaryExpression(node) && node.end <= callee.pos &&
              node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
              checker.getSymbolAtLocation(node.left)?.valueDeclaration === binding) {
            const guards=flow.required(node,scope)
            let certain=true
            for (const {condition,truth} of guards) {
              const test=flow.test(condition)
              if (!test || !facts.has(test.symbol)) certain=false
              else if (facts.get(test.symbol)!==(test.positive===truth)) return
            }
            if (ts.isExpressionStatement(node.parent) && (node.parent.parent===scope ||
                (guards.length && certain))) possible.length=0
            possible.push(node.right)
          }
          ts.forEachChild(node,visit)
        }
        visit(scope)
        if (possible.length) return possible.some(value=>MethodWrites.isAssign(value,checker,seen))
      }
    }
    if (binding && ts.isVariableDeclaration(binding) && ts.isVariableDeclarationList(binding.parent) &&
        ts.isForOfStatement(binding.parent.parent)) {
      const loop=binding.parent.parent
      const entries=StoredOperations.read(loop.expression,loop,checker)
      if (entries) return entries.some(item=>MethodWrites.isAssign(item,checker,seen))
    }
    if (binding && ts.isBindingElement(binding) && ts.isArrayBindingPattern(binding.parent)) {
      const owner=binding.parent.parent
      if (ts.isVariableDeclaration(owner) && owner.initializer) {
        const entries=StoredOperations.destructure(owner.initializer,binding,callee,checker)
        if (entries) return entries.some(item=>MethodWrites.isAssign(item,checker,seen))
      }
      if (binding.parent.elements[1]===binding && ts.isVariableDeclaration(owner) &&
          ts.isVariableDeclarationList(owner.parent) && ts.isForOfStatement(owner.parent.parent)) {
        const loop=owner.parent.parent
        const entries=StoredOperations.read(loop.expression,loop,checker)
        if (entries) return entries.some(item=>MethodWrites.isAssign(item,checker,seen))
      }
    }
    if (ts.isElementAccessExpression(callee)) {
      const entries=StoredOperations.read(callee.expression,callee,checker,callee.argumentExpression)
      if (entries) return entries.some(item=>MethodWrites.isAssign(item,checker,seen))
    }
    if (ts.isCallExpression(callee)) {
      const access=callee.expression
      if (ts.isPropertyAccessExpression(access) && ['get','at','pop','shift'].includes(access.name.text)) {
        const selected=StoredOperations.read(access.expression,callee,checker,
          callee.arguments[0],access.name.text==='pop'||access.name.text==='shift'?access.name.text:undefined)
        if (selected) return selected
          .some(item=>MethodWrites.isAssign(item,checker,seen))
      }
      const decl = checker.getResolvedSignature(callee)?.declaration
      if (decl && ts.isFunctionLike(decl) && 'body' in decl && decl.body) {
        const body = decl.body
        const returned = ts.isBlock(body) && body.statements.length === 1 ? body.statements[0] : body
        const result = returned && ts.isReturnStatement(returned) ? returned.expression : returned
        if (result && ts.isExpression(result)) {
          const origin = checker.getSymbolAtLocation(result)?.valueDeclaration
          if (origin && ts.isParameter(origin) && origin.parent === decl) {
            const arg = callee.arguments[decl.parameters.indexOf(origin)]
            if (arg) return MethodWrites.isAssign(arg,checker,seen)
          }
          return MethodWrites.isAssign(result,checker,seen)
        }
      }
    }
    if (binding && ts.isBindingElement(binding) && ts.isObjectBindingPattern(binding.parent)) {
      const owner = binding.parent.parent
      const name = binding.propertyName ?? binding.name
      if (ts.isVariableDeclaration(owner) && owner.initializer && ts.isIdentifier(name)) {
        const source = checker.getTypeAtLocation(Expression.constant(owner.initializer,checker))
        const property = source.getProperty(name.text)
        if (property) type = checker.getTypeOfSymbolAtLocation(property,owner)
      }
    }
    const declaration = type.getCallSignatures()[0]?.declaration
    return !!declaration && ts.isMethodSignature(declaration) && ts.isIdentifier(declaration.name) &&
      declaration.name.text === 'assign' && ts.isInterfaceDeclaration(declaration.parent) &&
      declaration.parent.name.text === 'ObjectConstructor' && declaration.getSourceFile().isDeclarationFile
  }

  private static patch(args:readonly ts.Expression[],spread:ts.Expression|undefined,checker:ts.TypeChecker):boolean {
    const values: {site: ts.Expression; type: ts.Type}[] = []
    const expand = (arg: ts.Expression): void => {
      if (!ts.isSpreadElement(arg) && arg !== spread) {
        values.push({site:arg, type:Expression.constraint(checker.getTypeAtLocation(Expression.constant(arg, checker)), checker)})
        return
      }
      const tuple = Expression.constant(ts.isSpreadElement(arg) ? arg.expression : arg, checker)
      if (ts.isArrayLiteralExpression(tuple)) tuple.elements.forEach(expand)
      else {
        const type = Expression.constraint(checker.getTypeAtLocation(tuple), checker)
        if (isTypeReference(type) && checker.isTupleType(type))
          for (const part of checker.getTypeArguments(type)) values.push({site:arg, type:part})
        else {
          const element = type.getNumberIndexType()
          if (element) values.push({site:arg, type:element})
        }
      }
    }
    args.forEach(expand)
    if (spread) expand(spread)
    const [first, ...sources] = values
    if (!first) return false
    const target = first.site
    const owner = first.type
    const view = ts.isSpreadElement(target) || target === spread ? owner :
      Expression.constraint(checker.getTypeAtLocation(target), checker)
    const protectedKey = (key: string): boolean => {
      for (const type of [view, owner]) {
        const member = type.getProperty(key)
        if (member && MethodWrites.protectedMember(type, member, checker, target)) return true
      }
      return false
    }
    const instance = owner.isClassOrInterface()
    // An erased destination exposes no writable member contract.
    if (sources.length && (owner.flags & ts.TypeFlags.NonPrimitive)) return true
    return sources.some(({type}) => {
      if (instance && (type.flags & ts.TypeFlags.NonPrimitive)) return true
      return (type.isUnion() ? type.types : [type]).some(
        (part) =>
          part
            .getProperties()
            .some(
              (key) =>
                !key.declarations?.some(
                  (d) => ts.isMethodDeclaration(d) && ts.isClassLike(d.parent),
                 ) && (protectedKey(key.name) ||
                   (instance && !owner.getProperty(key.name))),
            ) ||
          (!!part.getStringIndexType() && (instance || view.getProperties().some(key => protectedKey(key.name)))),
      )
    })
  }
}
