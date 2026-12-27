import { Option } from '@bloodyowl/boxed';
import ts from 'typescript';
const boxed = {
    declarationSuffix: '/@bloodyowl/boxed/dist/src/OptionResult.d.ts',
    some: 'Some',
    fromNullable: 'fromNullable',
    fromUndefined: 'fromUndefined',
    fromNull: 'fromNull',
};
export class FieldPresence {
    checker;
    contract;
    writes = new Map();
    constructor(checker, contract) {
        this.checker = checker;
        this.contract = contract;
    }
    static check(program, sources, contract = boxed) {
        const analysis = new FieldPresence(program.getTypeChecker(), contract);
        for (const source of sources)
            analysis.visit(source);
        const fields = new Map();
        for (const [field, present] of analysis.writes) {
            if (!present)
                continue;
            const source = field.getSourceFile();
            const group = fields.get(source) ?? [];
            group.push(field);
            fields.set(source, group);
        }
        return fields;
    }
    visit(node) {
        if (ts.isPropertyDeclaration(node)) {
            const initial = Option.fromUndefined(node.initializer);
            if (initial.isSome())
                this.record(node, initial.value);
        }
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
            this.assignment(node.left, node.right);
        if (ts.isObjectLiteralExpression(node)) {
            const context = Option.fromUndefined(this.checker.getContextualType(node));
            if (context.isSome())
                this.literal(node, context.value);
        }
        if (ts.isCallExpression(node))
            this.boxedLiteral(node);
        ts.forEachChild(node, (child) => {
            this.visit(child);
        });
    }
    assignment(left, value) {
        let target = left;
        while (ts.isParenthesizedExpression(target))
            target = target.expression;
        if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target))
            this.write(this.checker.getSymbolAtLocation(ts.isPropertyAccessExpression(target) ? target.name : target.argumentExpression), value);
    }
    boxedLiteral(call) {
        const argument = Option.fromUndefined(call.arguments[0]);
        if (argument.isNone() || !ts.isObjectLiteralExpression(argument.value))
            return;
        const context = Option.fromUndefined(this.checker.getContextualType(call));
        if (context.isNone() || !context.value.isUnion())
            return;
        for (const part of context.value.types) {
            if (!this.variant(part, 'Some'))
                continue;
            const payload = part.getProperty('value');
            if (!payload)
                throw new TypeError('Some requires a value property');
            this.literal(argument.value, this.checker.getTypeOfSymbolAtLocation(payload, call));
        }
    }
    literal(node, context) {
        for (const member of node.properties) {
            if (ts.isSpreadAssignment(member)) {
                for (const property of this.checker.getTypeAtLocation(member.expression).getProperties())
                    this.write(context.getProperty(property.name), member.expression);
            }
            else if (ts.isPropertyAssignment(member) || ts.isShorthandPropertyAssignment(member)) {
                if (ts.isComputedPropertyName(member.name))
                    continue;
                this.write(context.getProperty(member.name.text), ts.isPropertyAssignment(member) ? member.initializer : member.name);
            }
        }
    }
    write(symbol, value) {
        const declarations = Option.fromUndefined(symbol?.declarations);
        if (declarations.isNone())
            return;
        for (const field of declarations.value)
            this.record(field, value);
    }
    record(field, value) {
        if (!ts.isPropertyDeclaration(field) && !ts.isPropertySignature(field))
            return;
        if (this.writes.get(field) === false || field.getSourceFile().isDeclarationFile)
            return;
        const annotation = Option.fromUndefined(field.type);
        if (annotation.isSome() && ts.isIndexedAccessTypeNode(annotation.value)) {
            const index = annotation.value.indexType;
            if (ts.isLiteralTypeNode(index) && ts.isStringLiteral(index.literal)) {
                const owner = this.checker.getTypeFromTypeNode(annotation.value.objectType);
                this.write(owner.getProperty(index.literal.text), value);
                return;
            }
        }
        const type = this.checker.getTypeAtLocation(field);
        if (!type.isUnion() ||
            !type.types.some((part) => this.variant(part, 'None')))
            return;
        this.writes.set(field, this.present(value));
    }
    variant(type, name) {
        const symbol = Option.fromUndefined(type.getSymbol());
        return (symbol.isSome() &&
            symbol.value.name === name &&
            symbol.value.declarations?.some((node) => this.owns(node)) === true);
    }
    owns(node) {
        return node
            .getSourceFile()
            .fileName.replaceAll('\\', '/')
            .endsWith(this.contract.declarationSuffix);
    }
    present(expression) {
        let value = expression;
        while (ts.isParenthesizedExpression(value))
            value = value.expression;
        if (ts.isConditionalExpression(value))
            return this.present(value.whenTrue) && this.present(value.whenFalse);
        if (ts.isSatisfiesExpression(value) || ts.isAsExpression(value))
            return this.present(value.expression);
        const type = this.checker.getTypeAtLocation(value);
        if (this.variant(type, 'Some'))
            return true;
        if (ts.isIdentifier(value)) {
            const binding = Option.fromUndefined(this.checker.getSymbolAtLocation(value)?.valueDeclaration);
            if (binding.isNone() || !ts.isVariableDeclaration(binding.value))
                return false;
            const initial = Option.fromUndefined(binding.value.initializer);
            return ((binding.value.parent.flags & ts.NodeFlags.Const) !== 0 &&
                initial.isSome() &&
                this.present(initial.value));
        }
        return ts.isCallExpression(value) && this.constructsSome(value);
    }
    constructsSome(value) {
        const signature = Option.fromUndefined(this.checker.getResolvedSignature(value)?.getDeclaration());
        if (signature.isNone() || !this.owns(signature.value))
            return false;
        const owner = signature.value.parent;
        if ((!ts.isVariableDeclaration(owner) && !ts.isPropertyDeclaration(owner)) ||
            !ts.isIdentifier(owner.name))
            return false;
        if (owner.name.text === this.contract.some)
            return true;
        const argument = Option.fromUndefined(value.arguments[0]);
        if (argument.isNone())
            return false;
        const input = this.checker.getTypeAtLocation(argument.value);
        if ((input.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)) !==
            0)
            return false;
        const nullPossible = this.checker.isTypeAssignableTo(this.checker.getNullType(), input);
        const undefinedPossible = this.checker.isTypeAssignableTo(this.checker.getUndefinedType(), input);
        switch (owner.name.text) {
            case this.contract.fromNullable:
                return !nullPossible && !undefinedPossible;
            case this.contract.fromUndefined:
                return !undefinedPossible;
            case this.contract.fromNull:
                return !nullPossible;
            default:
                return false;
        }
    }
}
