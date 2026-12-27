import ts from 'typescript';
import { Option } from '@bloodyowl/boxed';
import { StaticRules } from './StaticRules.js';
import { StaticDispatch } from './StaticDispatch.js';
export class AccessRules {
    constructor() { }
    static objectReflection = new Set([
        'hasOwn',
        'keys',
        'entries',
        'values',
        'getOwnPropertyDescriptor',
        'getOwnPropertyDescriptors',
        'getOwnPropertyNames',
        'getOwnPropertySymbols',
    ]);
    static listSubscripts(program, source, report) {
        const checker = program.getTypeChecker();
        const visit = (node) => {
            if (ts.isElementAccessExpression(node)) {
                const key = StaticRules.memberExpression(node.argumentExpression);
                const type = checker.getTypeAtLocation(node.argumentExpression);
                if (!AccessRules.isProtocolKey(key) &&
                    (ts.isNumericLiteral(key) || AccessRules.isNumericIndex(type, checker)) &&
                    !AccessRules.isList(ts.isOptionalChain(node)
                        ? checker.getNonNullableType(checker.getTypeAtLocation(node.expression))
                        : checker.getTypeAtLocation(node.expression), program)) {
                    report(node.getStart(source), '数值下标只用于列表。字典请使用 Map 或 ReadonlyMap。');
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(source);
    }
    static isNumericIndex(type, checker) {
        return ((type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never)) === 0 &&
            checker.isTypeAssignableTo(type, checker.getNumberType()));
    }
    static binaryLists = new Set([
        'Int8Array',
        'Uint8Array',
        'Uint8ClampedArray',
        'Int16Array',
        'Uint16Array',
        'Int32Array',
        'Uint32Array',
        'Float16Array',
        'Float32Array',
        'Float64Array',
        'BigInt64Array',
        'BigUint64Array',
    ]);
    static isList(type, program) {
        const checker = program.getTypeChecker();
        const constraint = Option.fromUndefined(checker.getBaseConstraintOfType(type));
        if (constraint.isSome() && constraint.value !== type)
            return AccessRules.isList(constraint.value, program);
        if (type.isUnion())
            return type.types.every((member) => AccessRules.isList(member, program));
        if (type.isIntersection())
            return type.types.some((member) => AccessRules.isList(member, program));
        if (checker.isArrayType(type) || checker.isTupleType(type))
            return true;
        const symbol = Option.fromUndefined(type.getSymbol());
        if (symbol.isNone())
            return false;
        if (AccessRules.binaryLists.has(symbol.value.name) &&
            symbol.value.declarations?.some((node) => program.isSourceFileDefaultLibrary(node.getSourceFile())) === true)
            return true;
        const declared = checker.getDeclaredTypeOfSymbol(symbol.value);
        return (declared.isClassOrInterface() &&
            checker
                .getBaseTypes(declared)
                .some((base) => AccessRules.isList(base, program)));
    }
    static isRuntimeReflection(node, sourceFile, getChecker, moduleBoundaries = []) {
        if (StaticDispatch.violates(node, () => getChecker(sourceFile)))
            return true;
        if (ts.isForInStatement(node) || ts.isDeleteExpression(node))
            return true;
        if (ts.isBinaryExpression(node))
            return (node.operatorToken.kind === ts.SyntaxKind.InKeyword ||
                AccessRules.checksMemberPresence(node));
        if (ts.isElementAccessExpression(node)) {
            const key = StaticRules.memberExpression(node.argumentExpression);
            if (ts.isNumericLiteral(key) || AccessRules.isProtocolKey(key))
                return false;
            const checker = getChecker(sourceFile);
            return !AccessRules.isNumericIndex(checker.getTypeAtLocation(node.argumentExpression), checker);
        }
        if (ts.isComputedPropertyName(node))
            return (!AccessRules.isProtocolKey(StaticRules.memberExpression(node.expression)) &&
                !AccessRules.isReferenceTrackerKey(node.expression, sourceFile));
        if (ts.isPropertyAccessExpression(node)) {
            const name = node.name.text;
            return (['hasOwnProperty', 'propertyIsEnumerable', 'isPrototypeOf'].includes(name) ||
                (AccessRules.objectReflection.has(name) &&
                    AccessRules.isObjectConstructor(StaticRules.memberExpression(node.expression))));
        }
        if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
            const binding = node.parent.parent;
            const name = node.propertyName ?? node.name;
            return ((ts.isIdentifier(name) || ts.isStringLiteralLike(name)) &&
                AccessRules.objectReflection.has(name.text) &&
                ts.isVariableDeclaration(binding) &&
                !!binding.initializer &&
                AccessRules.isObjectConstructor(StaticRules.memberExpression(binding.initializer)));
        }
        return (ts.isCallExpression(node) &&
            node.expression.kind === ts.SyntaxKind.ImportKeyword &&
            !moduleBoundaries.some((range) => node.pos >= range.start && node.end <= range.end) &&
            !!node.arguments[0] &&
            !ts.isStringLiteralLike(StaticRules.memberExpression(node.arguments[0])));
    }
    static checksMemberPresence(node) {
        if (![
            ts.SyntaxKind.EqualsEqualsToken,
            ts.SyntaxKind.EqualsEqualsEqualsToken,
            ts.SyntaxKind.ExclamationEqualsToken,
            ts.SyntaxKind.ExclamationEqualsEqualsToken,
        ].includes(node.operatorToken.kind))
            return false;
        const operands = [node.left, node.right].map(StaticRules.memberExpression);
        const missing = operands.some((operand) => ts.isIdentifier(operand) && operand.text === 'undefined');
        const capability = operands.some((operand) => ts.isStringLiteralLike(operand) && ['undefined', 'function'].includes(operand.text));
        if (missing)
            return true;
        return operands.some((operand) => {
            if (ts.isTypeOfExpression(operand)) {
                const value = StaticRules.memberExpression(operand.expression);
                return (capability &&
                    (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)));
            }
            return false;
        });
    }
    static isReferenceTrackerKey(key, source) {
        if (!ts.isIdentifier(key) || !['READ', 'CALL'].includes(key.text))
            return false;
        return source.statements.some((statement) => ts.isImportDeclaration(statement) &&
            ts.isStringLiteral(statement.moduleSpecifier) &&
            statement.moduleSpecifier.text === '@eslint-community/eslint-utils' &&
            !!statement.importClause?.namedBindings &&
            ts.isNamedImports(statement.importClause.namedBindings) &&
            statement.importClause.namedBindings.elements.some((item) => item.name.text === key.text && (item.propertyName ?? item.name).text === key.text));
    }
    static isProtocolKey(key) {
        return (ts.isPropertyAccessExpression(key) &&
            ts.isIdentifier(key.expression) &&
            key.expression.text === 'Symbol' &&
            [
                'asyncDispose',
                'asyncIterator',
                'dispose',
                'hasInstance',
                'isConcatSpreadable',
                'iterator',
                'match',
                'matchAll',
                'replace',
                'search',
                'species',
                'split',
                'toPrimitive',
                'toStringTag',
                'unscopables',
            ].includes(key.name.text));
    }
    static isObjectConstructor(expression) {
        return ts.isIdentifier(expression)
            ? expression.text === 'Object'
            : ts.isPropertyAccessExpression(expression) &&
                expression.name.text === 'Object' &&
                ts.isIdentifier(expression.expression) &&
                expression.expression.text === 'globalThis';
    }
}
