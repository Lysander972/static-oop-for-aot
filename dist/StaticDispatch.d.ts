import ts from 'typescript';
/** Shared by the ESLint preset and emitters that depend on stable class layouts. */
export declare const pluginNamespace = "static-oop";
export declare class StaticDispatch {
    private constructor();
    static readonly rule: string;
    static readonly message = "\u7981\u6B62\u52A8\u6001\u57FA\u7C7B\u3001\u88C5\u9970\u5668\u3001\u539F\u578B\u53CD\u5C04\u548C\u81EA\u5B9A\u4E49 instanceof\uFF1B\u4F7F\u7528\u5177\u540D\u7C7B\u3001\u9759\u6001\u7EE7\u627F\u548C\u65B9\u6CD5\u91CD\u5199\u3002";
    private static readonly prototypeOperations;
    static violates(node: ts.Node, checker: () => ts.TypeChecker): boolean;
    private static member;
    private static fixedBase;
}
