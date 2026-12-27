import ts from 'typescript';
export declare class TypeRules {
    private constructor();
    private static readonly containerNames;
    static checkNode(node: ts.Node, report: (message: string) => void, exempted: (node: ts.Node) => boolean): void;
    private static isOpaque;
}
