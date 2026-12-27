import type ts from 'typescript';
export declare class Diagnostic {
    readonly ruleId: string;
    readonly message: string;
    readonly severity = 2;
    readonly filePath: string;
    readonly line: number;
    readonly column: number;
    constructor(source: ts.SourceFile, position: number, ruleId: string, message: string);
    static format(item: Diagnostic): string;
}
