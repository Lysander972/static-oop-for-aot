export class JavaStyle {
    constructor() { }
    static rules = {
        'no-eval': 'error',
        'no-constant-binary-expression': 'error',
        'no-duplicate-case': 'error',
        'no-fallthrough': 'error',
        'no-unreachable': 'error',
        'no-unreachable-loop': 'error',
        'no-unsafe-negation': 'error',
        'no-self-assign': 'error',
        'no-self-compare': 'error',
        'no-sequences': 'error',
        'no-new-wrappers': 'error',
        'no-promise-executor-return': 'error',
        'array-callback-return': 'error',
        'no-loss-of-precision': 'error',
        'no-compare-neg-zero': 'error',
        'unicorn/no-useless-collection-argument': 'error',
        'unicorn/no-unnecessary-string-trim': 'error',
        'unicorn/prefer-string-slice': 'error',
        'unicorn/prefer-code-point': 'error',
        'unicorn/no-hex-escape': 'error',
        'unicorn/escape-case': 'error',
        'unicorn/throw-new-error': 'error',
        'unicorn/no-instanceof-array': 'error',
        'no-template-curly-in-string': 'error',
        'no-var': 'error',
        'no-param-reassign': ['error', { props: true }],
        '@typescript-eslint/prefer-readonly': 'error',
        '@typescript-eslint/no-unused-vars': 'off',
        'no-unsafe-finally': 'error',
        'no-implicit-coercion': ['error', { boolean: false }],
        '@typescript-eslint/require-array-sort-compare': 'error',
        '@typescript-eslint/switch-exhaustiveness-check': 'error',
        '@typescript-eslint/no-unsafe-type-assertion': 'error',
        '@typescript-eslint/ban-ts-comment': [
            'error',
            { 'ts-expect-error': true, 'ts-ignore': true, 'ts-nocheck': true },
        ],
        '@typescript-eslint/explicit-member-accessibility': ['error', { accessibility: 'explicit' }],
        '@typescript-eslint/explicit-function-return-type': [
            'error',
            { allowExpressions: false, allowTypedFunctionExpressions: false },
        ],
        '@typescript-eslint/typedef': [
            'error',
            {
                parameter: true,
                arrowParameter: true,
                memberVariableDeclaration: true,
                variableDeclaration: true,
                arrayDestructuring: true,
                objectDestructuring: true,
            },
        ],
        '@typescript-eslint/no-extraneous-class': ['error', { allowStaticOnly: true }],
        '@typescript-eslint/no-invalid-void-type': ['error', { allowAsThisParameter: true }],
        '@typescript-eslint/strict-boolean-expressions': [
            'error',
            {
                allowAny: false,
                allowString: false,
                allowNumber: false,
                allowNullableObject: false,
                allowNullableBoolean: false,
                allowNullableString: false,
                allowNullableNumber: false,
            },
        ],
        '@typescript-eslint/no-unnecessary-condition': 'error',
        '@typescript-eslint/no-non-null-assertion': 'error',
    };
    static catchRules(errorClassNames = []) {
        return {
            'no-empty': ['error', { allowEmptyCatch: false }],
            'no-useless-catch': 'error',
            'preserve-caught-error': [
                'error',
                {
                    requireCatchParameter: true,
                    ...(errorClassNames.length ? { errorClassNames } : {}),
                },
            ],
        };
    }
    static syntax(topLevelExceptions = '', exportExceptions = '') {
        const bareErrors = [
            'Error',
            'AggregateError',
            'EvalError',
            'RangeError',
            'ReferenceError',
            'SyntaxError',
            'TypeError',
            'URIError',
        ];
        const exportedDeclarations = {
            selector: 'ExportNamedDeclaration:not([declaration.type="ClassDeclaration"]):not([declaration.type="TSInterfaceDeclaration"]):not([declaration.type="TSEnumDeclaration"]):not([declaration.type="TSTypeAliasDeclaration"])' +
                exportExceptions,
            message: '直接导出 class、interface、enum 或 type 别名。',
        };
        const standaloneFunction = {
            selector: 'FunctionDeclaration',
            message: '函数行为放入类方法。',
        };
        const typeAssertion = {
            selector: 'TSAsExpression',
            message: '禁止 as 断言；用显式类型、schema 收窄或受检工厂表达。',
        };
        const restrictedSyntax = [
            {
                selector: 'TSTypePredicate',
                message: '禁止类型谓词 is；类型判断使用 instanceof 或结构化解析。',
            },
            {
                selector: 'Identifier[optional=true]',
                message: '禁止可选形参；缺省语义经 Option 或显式重载表达。',
            },
            {
                selector: 'TSPropertySignature[optional=true], TSMethodSignature[optional=true]',
                message: '禁止可选成员；可空语义经 Option 字段表达。',
            },
            {
                selector: 'TSUndefinedKeyword',
                message: '类型注解禁止 undefined；可空语义经 Option 包装表达。',
            },
            {
                selector: 'PropertyDefinition[accessibility!="private"][readonly!=true], TSParameterProperty[accessibility!="private"][readonly!=true]',
                message: '可变状态必须私有；对外字段必须只读。',
            },
            {
                selector: ':matches(FunctionExpression, ArrowFunctionExpression, TSMethodSignature, TSFunctionType) > Identifier.params > TSTypeAnnotation > TSArrayType',
                message: '数组输入必须使用 readonly 数组。',
            },
            {
                selector: ':matches(FunctionExpression, ArrowFunctionExpression, TSMethodSignature, TSFunctionType) > Identifier.params > TSTypeAnnotation > TSTypeReference' +
                    JavaStyle.attributes(['typeName.name'], ['Array', 'Map', 'Set']),
                message: '集合输入必须使用 ReadonlyArray、ReadonlyMap 或 ReadonlySet。',
            },
            {
                selector: 'Program > :not(ImportDeclaration):not(ClassDeclaration):not(TSInterfaceDeclaration):not(TSEnumDeclaration):not(TSTypeAliasDeclaration):not(ExportNamedDeclaration)' +
                    topLevelExceptions,
                message: '顶层只允许 import、class、interface、enum、type 别名。',
            },
            standaloneFunction,
        ];
        const namedFailure = {
            selector: [
                ':matches(NewExpression, CallExpression)' +
                    JavaStyle.attributes(['callee.name'], bareErrors),
                'MemberExpression' +
                    JavaStyle.attributes(['object.name'], ['globalThis', 'global', 'window', 'self']) +
                    JavaStyle.attributes(['property.name', 'property.value'], bareErrors),
                'VariableDeclarator' + JavaStyle.attributes(['init.name'], bareErrors),
            ].join(', '),
            message: '使用可按类型或代码识别的具名异常，并将诊断信息、上下文及原始原因分字段保存。',
        };
        return { typeAssertion, exportedDeclarations, restrictedSyntax, namedFailure };
    }
    static attributes(paths, names) {
        return (':matches(' +
            paths
                .flatMap((path) => names.map((name) => `[${path}=${JSON.stringify(name)}]`))
                .join(', ') +
            ')');
    }
}
