import ts from 'typescript';
export interface OptionContract {
    readonly declarationSuffix: string;
    readonly some: string;
    readonly fromNullable: string;
    readonly fromUndefined: string;
    readonly fromNull: string;
}
export declare class FieldPresence {
    private readonly checker;
    private readonly contract;
    private readonly writes;
    private constructor();
    static check(program: ts.Program, sources: readonly ts.SourceFile[], contract?: OptionContract): ReadonlyMap<ts.SourceFile, readonly (ts.PropertySignature | ts.PropertyDeclaration)[]>;
    private visit;
    private assignment;
    private boxedLiteral;
    private literal;
    private write;
    private record;
    private variant;
    private owns;
    private present;
    private constructsSome;
}
