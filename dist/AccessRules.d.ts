import ts from 'typescript';
export declare class AccessRules {
    private constructor();
    private static readonly objectReflection;
    static listSubscripts(program: ts.Program, source: ts.SourceFile, report: (position: number, message: string) => void): void;
    private static isNumericIndex;
    private static readonly binaryLists;
    private static isList;
    static isRuntimeReflection(node: ts.Node, sourceFile: ts.SourceFile, getChecker: (source: ts.SourceFile) => ts.TypeChecker, moduleBoundaries?: readonly {
        start: number;
        end: number;
    }[]): boolean;
    private static checksMemberPresence;
    private static isReferenceTrackerKey;
    private static isProtocolKey;
    private static isObjectConstructor;
}
