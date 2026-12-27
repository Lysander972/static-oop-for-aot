import ts from 'typescript';
export declare class FallbackRule {
    private constructor();
    static check(sourceFile: ts.SourceFile, emit: (position: number, message: string) => void): void;
}
