import ts from 'typescript';
import { StaticRules } from './StaticRules.js';
/** Shared by the ESLint preset and emitters that depend on stable class layouts. */
export const pluginNamespace = 'static-oop';
export class StaticDispatch {
    constructor() { }
    static rule = pluginNamespace + '/no-reflection';
    static message = '禁止动态基类、装饰器、原型反射和自定义 instanceof；使用具名类、静态继承和方法重写。';
    static prototypeOperations = new Set([
        'create',
        'getPrototypeOf',
        'setPrototypeOf',
        'defineProperty',
        'defineProperties',
    ]);
    static violates(node, checker) {
        if (ts.isDecorator(node) || ts.isClassExpression(node))
            return true;
        if (ts.isIdentifier(node) && (node.text === 'Reflect' || node.text === 'Proxy')) {
            if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
                return (ts.isIdentifier(node.parent.expression) && node.parent.expression.text === 'globalThis');
            const declaration = checker().getSymbolAtLocation(node)?.valueDeclaration;
            return !declaration || declaration.getSourceFile().isDeclarationFile;
        }
        if (ts.isHeritageClause(node) &&
            node.token === ts.SyntaxKind.ExtendsKeyword &&
            ts.isClassLike(node.parent)) {
            return node.types.some((base) => !StaticDispatch.fixedBase(base.expression, checker()));
        }
        if (ts.isPropertyAccessExpression(node))
            return StaticDispatch.member(node.name.text, node.expression, checker);
        if (ts.isElementAccessExpression(node)) {
            const key = StaticRules.memberExpression(node.argumentExpression);
            if (ts.isStringLiteralLike(key))
                return StaticDispatch.member(key.text, node.expression, checker);
            if (ts.isNumericLiteral(key))
                return false;
            const type = checker().getTypeAtLocation(node.expression);
            return (type.getConstructSignatures().length > 0 ||
                ['ObjectConstructor', 'SymbolConstructor', 'Reflect'].includes(type.getSymbol()?.name ?? ''));
        }
        if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
            const key = node.propertyName ?? node.name;
            const binding = node.parent.parent;
            if (ts.isComputedPropertyName(key))
                return true;
            if (ts.isIdentifier(key) || ts.isStringLiteralLike(key))
                return StaticDispatch.member(key.text, ts.isVariableDeclaration(binding) && binding.initializer
                    ? binding.initializer
                    : node.parent, checker);
        }
        if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
            const key = node.name;
            const assignment = node.parent.parent;
            const destructured = ts.isBinaryExpression(assignment) && assignment.left === node.parent;
            if (destructured && ts.isComputedPropertyName(key))
                return true;
            if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) {
                if (key.text === '__proto__')
                    return true;
                if (destructured)
                    return StaticDispatch.member(key.text, assignment.right, checker);
            }
        }
        return false;
    }
    static member(name, receiver, checker) {
        if ([
            '__proto__',
            '__defineGetter__',
            '__defineSetter__',
            '__lookupGetter__',
            '__lookupSetter__',
        ].includes(name))
            return true;
        if (name !== 'prototype' &&
            name !== 'hasInstance' &&
            !StaticDispatch.prototypeOperations.has(name))
            return false;
        const owner = ts.isExpression(receiver) ? StaticRules.memberExpression(receiver) : receiver;
        const type = checker().getTypeAtLocation(owner);
        if (name === 'prototype')
            return (type.getConstructSignatures().length > 0 ||
                type.getCallSignatures().length > 0 ||
                type.getSymbol()?.name === 'Function' ||
                (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0);
        const global = ts.isIdentifier(owner)
            ? owner.text
            : ts.isPropertyAccessExpression(owner) &&
                ts.isIdentifier(owner.expression) &&
                owner.expression.text === 'globalThis'
                ? owner.name.text
                : '';
        const symbol = type.getSymbol()?.name;
        if (name === 'hasInstance')
            return global === 'Symbol' || symbol === 'SymbolConstructor';
        return (global === 'Object' ||
            global === 'Reflect' ||
            symbol === 'ObjectConstructor' ||
            symbol === 'Reflect');
    }
    static fixedBase(expression, checker) {
        const base = StaticRules.memberExpression(expression);
        if (!ts.isIdentifier(base) && !ts.isPropertyAccessExpression(base))
            return false;
        let symbol = checker.getSymbolAtLocation(base);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias)
            symbol = checker.getAliasedSymbol(symbol);
        const declaration = symbol?.valueDeclaration;
        // Syntax-only linting cannot resolve imported classes.
        return (!declaration ||
            ts.isClassDeclaration(declaration) ||
            declaration.getSourceFile().isDeclarationFile);
    }
}
