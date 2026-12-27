import ts from 'typescript';
export declare enum StyleRule {
    Union = "no-union",
    Catch = "catch-dispatch",
    Unknown = "no-internal-unknown",
    Runtime = "no-reflection"
}
export interface BoundaryContext {
    readonly externalInputs: readonly {
        readonly start: number;
        readonly end: number;
    }[];
    readonly isRuntimeReflection: (node: ts.Node) => boolean;
}
export declare class StaticRules {
    private constructor();
    static check(sourceFile: ts.SourceFile, baseline: string, rule: StyleRule, report: (position: number, message: string) => void, boundaries: (file: ts.SourceFile) => BoundaryContext): void;
    private static findings;
    private static parentKind;
    private static isRejectionBinding;
    private static violatesCatch;
    private static matchesException;
    private static isUnionProjection;
    static memberExpression(this: void, expression: ts.Expression): ts.Expression;
}
