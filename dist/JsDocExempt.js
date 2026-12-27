import ts from 'typescript';
import { Option } from '@bloodyowl/boxed';
export class JsDocExempt {
    constructor() { }
    static isDocHost(node) {
        return (ts.isClassDeclaration(node) ||
            ts.isInterfaceDeclaration(node) ||
            ts.isEnumDeclaration(node) ||
            ts.isTypeAliasDeclaration(node) ||
            ts.isMethodSignature(node) ||
            ts.isConstructorDeclaration(node) ||
            ((ts.isMethodDeclaration(node) ||
                ts.isGetAccessorDeclaration(node) ||
                ts.isSetAccessorDeclaration(node)) &&
                !ts.isObjectLiteralExpression(node.parent)) ||
            (ts.isFunctionDeclaration(node) && ts.isSourceFile(node.parent)));
    }
    static ranges(sourceFile, tagName) {
        const ranges = [];
        const visit = (node) => {
            if (JsDocExempt.isDocHost(node) &&
                ts
                    .getJSDocTags(node)
                    .some((tag) => tag.tagName.text === tagName &&
                    Option.fromUndefined(tag.comment).isSome())) {
                ranges.push({ start: node.getStart(sourceFile, true), end: node.end });
            }
            ts.forEachChild(node, visit);
        };
        visit(sourceFile);
        return ranges;
    }
}
