import ts from 'typescript';
interface ReviewRange {
    readonly start: number;
    readonly end: number;
}
export declare class JsDocExempt {
    private constructor();
    private static isDocHost;
    static ranges(sourceFile: ts.SourceFile, tagName: string): readonly ReviewRange[];
}
export {};
