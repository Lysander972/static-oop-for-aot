import ts from 'typescript';
interface Finding {
    readonly position: number;
    readonly message: string;
}
export declare class CheckedExceptionRules {
    private readonly program;
    private readonly root;
    constructor(program: ts.Program, root: ts.Type);
    check(source: ts.SourceFile): readonly Finding[];
    private static checkFunction;
    private static validateThrowsTags;
    private static throwsTypes;
    private static checkedType;
    private static contractMembers;
    private static contractType;
    private static jsDocTags;
    private static effects;
    private static throwEffects;
    private static narrowCaught;
    private static callEffects;
    private static catchEffects;
    private static uncoveredExceptions;
    private static checkBranchOrder;
    private static dispatch;
    private static branchType;
    private static expressionTypes;
    private static uniqueTypes;
    private static inherits;
}
export {};
