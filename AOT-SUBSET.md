# AOT 语法子集

适用范围是使用 `staticOop({ rules: 'all' })` 的 TypeScript 实现文件，含 TSX。使用项目的 TypeScript Program，打开严格类型检查、`noUncheckedIndexedAccess` 和 `exactOptionalPropertyTypes`。TSX 项目提供自己的 JSX 类型。以下规则名省略前缀 `static-oop/`。

**接受条件**为 TypeScript 类型检查通过、完整预设无诊断，且每个节点与每个解析到的库符号都落在封闭白名单内。未列入即拒绝。解析失败即拒绝。每行的接受示例都须同时满足其他行。类型信息、成员来源和调用位置是判定的一部分。编译器是否能绑定到唯一实现，单独由编译器判断。

## 封闭世界

默认拒绝。语法种类、标准库符号、项目约定库符号构成封闭集合。进入集合之后，再执行后文语义规则。分析器遇到未建模操作直接报错。

判定按 TypeScript 解析到的声明，不按名字字符串。别名、解构、`bind` 之后仍指向同一符号。

### 语法集合

默认未列出的语法种类一律拒绝。包括 `arguments`、`namespace`、模块增强、`with`、`eval`、动态 `import()`、`keyof`、交叉类型、条件类型、`infer`、映射类型、模板字面量类型、类型别名、联合类型、`as`、类型谓词、可选形参与可选成员、注解中的 `undefined`。`declare` 修饰符、`import type` 与 `import { type X }` 默认允许。使用者可通过 `syntaxWhitelist` 扩展语法集合。

- 顶层只允许：`import`、具名 `class`、`interface`、`enum`，以及它们的直接具名导出、`export { } from` 再导出和 `export * from` 再导出。`export default` 可导出允许的声明或表达式。默认导出函数声明需要启用 `allowDefaultFunction`。
- 声明只允许：类方法、构造器、访问器、私有可变字段、公开只读字段、方法内局部变量、局部箭头和函数表达式。受检异常用官方 JSDoc `@throws {异常类}` 声明。非受检异常可以抛出，也可以用同一标签作可选说明。
- 语句只允许：块、`if`、`switch`、`for`、`for...of`、`while`、`do`、`return`、`throw`、`try/catch`、`break`、`continue`、表达式语句、局部声明。
- 表达式只允许：字面量、标识符、`this`、`super`、具名成员、列表数值下标、调用、`new`、`===`/`!==`、算术与比较、位运算、`&&`/`||`、对应复合赋值、三元、对象与数组字面量、展开、解构、`instanceof`、受约束的 `typeof`、`satisfies`。`!`、`&&`、`||`、`&&=`、`||=`、`if`/`while`/`do`/`for` 条件与三元条件必须是布尔值。
- 类型只允许：`interface`、`enum`、`class`、普通类型参数和约束、只读集合、`Option`、具名受检异常、具名非受检异常。

### 库符号集合

**默认库允许：**

- `Array` / `ReadonlyArray`：`length`、`push`、`pop`、`shift`、`unshift`、`splice`、`slice`、`map`、`filter`、`reduce`、`reduceRight`、`forEach`、`concat`、`reverse`、`sort`、`fill`、`copyWithin`、`at`、`find`、`findLast`、`findIndex`、`findLastIndex`、`some`、`every`、`includes`、`indexOf`、`lastIndexOf`、`flatMap`、`flat`、`join`、`keys`、`values`、`entries`、`toReversed`、`toSorted`、`toSpliced`、`with`、`toString`、`toLocaleString`、`Array.from`、`Array.isArray`
- 元组与二进制列表：数值下标与 `length`。二进制列表为 `Int8Array`、`Uint8Array`、`Uint8ClampedArray`、`Int16Array`、`Uint16Array`、`Int32Array`、`Uint32Array`、`Float16Array`、`Float32Array`、`Float64Array`、`BigInt64Array`、`BigUint64Array`
- `Map` / `ReadonlyMap` / `WeakMap` / `ReadonlyWeakMap`：`set`、`get`、`has`、`delete`、`clear`、`forEach`、`entries`、`keys`、`values`、`size`
- `Set` / `ReadonlySet`：`add`、`has`、`delete`、`forEach`、`keys`、`values`、`entries`、`size`
- `WeakSet`：`add`、`has`、`delete`
- `Object.assign`、`Object.is`
- 函数的 `bind`、`call`、`apply`
- `Math` 全部成员，`Number` 全部成员，`Infinity`、`NaN`
- `String`：`length`、`slice`、`substring`、`includes`、`startsWith`、`endsWith`、`indexOf`、`lastIndexOf`、`charAt`、`charCodeAt`、`codePointAt`、`concat`、`trim`、`trimStart`、`trimEnd`、`toLowerCase`、`toUpperCase`、`padStart`、`padEnd`、`repeat`、`split`、`replace`、`replaceAll`、`search`、`normalize`、`isWellFormed`、`toWellFormed`、`localeCompare`、`at`、`toString`、`valueOf`、`String(...)`
- `JSON.stringify`
- `Promise`：`resolve`、`reject`、`all`、`allSettled`、`race`、`then`、`catch`、`finally`
- `TypeError`
- 类型工具：`Pick`、`Omit`、`Readonly`、`ReturnType`、`Exclude`、`Extract`、`NonNullable`、`Parameters`、`ConstructorParameters`、`InstanceType`、`ThisParameterType`、`OmitThisParameter`、`Awaited`、`Iterable`、`Iterator`、`IterableIterator`
- 迭代协议成员

**约定库允许：**

- `typescript`：编译器 API 的全部导出和成员
- `static-oop-for-aot`：`CheckedException`、`UncheckedException`、`Dict`、`Result`，以及 `Option.fromUndefined`、`fromNullable`、`fromNull`、`fromPredicate`、`Some`、`None`、`isSome`、`isNone`、`match`、`tapSome`、`getOr`、`get`、`map`、`flatMap`、`filter`、`orElse`、`mapOr`、`equals`、`all`

默认库与约定库中其余符号一律拒绝。包括 `Object.keys`、`values`、`entries`、`fromEntries`、`hasOwn`、`getOwnPropertyDescriptor`、`getOwnPropertyDescriptors`、`getOwnPropertyNames`、`getOwnPropertySymbols`、`freeze`、`seal`、`preventExtensions`、`isFrozen`、`isSealed`、`isExtensible`、`groupBy`、`Object(...)`、`new Object(...)`、`Reflect`、`Proxy`、`JSON.parse`、`RegExp.exec`、`String.match`、`Partial`、`Record`、裸 `Error` 构造器、`Function` 构造器、`Boolean(...)`。

项目内符号解析到本 Program 的类、接口、枚举、方法、字段，按后文名义类型、写入和接收者规则判定。

### 使用者扩展

使用者可在 `staticOop` 中分别扩展库白名单和语法白名单。

- `whitelist` 指定库名且值为 `true` 时，该库解析到的导出全部进入白名单。
- `whitelist` 指定库名及成员清单时，仅清单中的导出或成员进入白名单。
- `syntaxWhitelist` 接受 TypeScript `SyntaxKind` 列表。例如 `[ts.SyntaxKind.TypeAliasDeclaration, ts.SyntaxKind.UnionType]` 允许类型别名和联合类型节点。每个子节点仍独立检查，库符号也继续检查。
- 指定节点种类可放开该节点的上下文限制，例如 `ts.SyntaxKind.FunctionDeclaration` 允许函数声明。指定运算符种类可放开对应运算，例如 `ts.SyntaxKind.QuestionQuestionToken` 或 `ts.SyntaxKind.KeyOfKeyword`。

扩展项与内置集合取并集。未写入扩展的语法和库仍按封闭集合拒绝。`syntaxWhitelist` 配置 `closed-world` 的接受范围，其他语义规则继续生效，按需通过 `syntax` 和 `rules` 配置。

## 声明和类型

| 规则 | 接受 | 拒绝 |
| --- | --- | --- |
| `closed-world` | 语法种类与库符号均在封闭白名单内，含 `syntaxWhitelist` 扩展的语法及 `whitelist` 扩展的库名或库内清单 | 未列入的语法种类、未列入的默认库或约定库符号、解析失败的库引用 |
| `declarations` | 顶层导入、具名类、接口、枚举。类方法、局部箭头与函数表达式。显式访问级别、私有可变字段、公开只读字段、只读集合形参 | 顶层变量（含导出的变量）、顶层行为语句、独立函数声明、类型谓词、可选形参与接口可选成员、显式 `undefined` 类型、公开可变字段、可变数组或 Map、Set 形参 |
| `named-exports` | 直接导出类、接口、枚举，以及 `export { } from` 与 `export * from` 再导出 | 导出变量或本地命名导出列表 |
| `nominal-class` | 类声明含写出的 `private` 实例字段或私有构造器 | 仅有静态字段、方法或公开实例字段的类；构造器参数属性，须改写成成员。隐式构造器按所属类识别，不要求签名带声明节点 |
| `no-inline-object` | 具名接口作声明类型，表达式使用对象字面量 | 在形参、字段、局部变量等声明中内联对象类型 |
| `typed-dictionary` | `ReadonlyMap<string, Item>` 等明确的键值类型 | `Record`、索引签名，以及字典的键或值为 `any`、`unknown`、`object`，或直接套入另一字典类型 |
| `no-type-alias` | 用 `interface` 描述结构，用 `enum` 描述有限值 | `type` 类型别名 |
| `no-any` | 明确的内部类型 | 显式 `any`。预设另检查不安全的赋值、传参、成员访问、调用和返回 |
| `no-computed-type` | 普通类型参数和约束 | 条件类型、`infer`、映射类型、模板字面量类型 |
| `no-union` | 字符串或数字字面量索引的类型投影 | 联合类型、动态索引投影及模板字面量类型 |
| `no-type-assertion` | 类型注解、初始化、`satisfies`、控制流收窄 | `as`、尖括号断言、字段及变量的确定赋值断言。表达式后的非空断言另由 TypeScript ESLint 拒绝 |
| `no-internal-unknown` | `catch` 绑定、Promise 拒绝回调的错误形参、配置并说明来源的外部输入 | 普通内部声明使用 `unknown` |
| `no-redundant-arrow-type` | 箭头上写全形参与返回类型；仅通过箭头表达函数类型 | 声明处再抄写 `Write`、`(x: number) => void` 等与箭头重复的类型 |
| `no-mutable-arrow-capture` | 箭头捕获 `const`、未改写的参数和每条路径只初始化一次的局部绑定 | 捕获时有路径未赋值，或绑定在所属作用域内被重新赋值 |

相等判断统一使用 `===` 和 `!==`。ESLint 的 `eqeqeq` 会拒绝 `==` 和 `!=`，包括与 `null` 比较。

计数和循环步进使用 `+= 1`、`-= 1` 等显式赋值。ESLint 的 `no-plusplus` 会拒绝全部 `++` 和 `--`，包括 `for` 循环的更新表达式。

## 对象、调用和数组

### `no-reflection`

| 操作 | 接受 | 拒绝 |
| --- | --- | --- |
| 类与继承 | 具名类、固定基类、正常重写、`instanceof`、迭代协议 | 类表达式、动态基类、原型操作、反射、代理、自定义 `instanceof`、装饰器 |
| 成员访问 | 具名成员、列表数值下标、标准协议成员、`Object.assign`、`Object.is` | 动态成员名、枚举对象成员、`Object.keys`/`values`/`entries`/`fromEntries`/`hasOwn`/`freeze`/`seal`/`preventExtensions`/`isFrozen`/`isSealed`/`isExtensible`/`groupBy`、`Object(...)`、`new Object(...)`、`in`、`delete`、探测成员是否存在（如 `typeof row.id === 'undefined'`、`typeof row.run === 'function'`）、动态构造函数 |
| 成员写入 | 普通声明字段、setter、可替换的函数值字段 | 替换类或接口方法、将只读函数成员转为可写、对实例追加未声明字段 |
| 类型转换 | `read(): number` 赋给同名方法或 `readonly read: () => number` | 赋给 `read: () => number`。字段、嵌套容器、工厂返回值、构造签名及函数参数按相应传递方向判定 |
| 接收者 | `item.read()`、`item.read.bind(item)`、兼容接收者的 `call` 和 `apply`、显式 `this: void` 的独立方法 | 提取普通实例方法独立使用；给依赖接收者的方法传错对象 |
| 批量写入 | `Object.assign(item, {score: 3})`，其中 score 是可写字段或 setter | 将方法名作为写入键，或向实例添加字段。常量别名、解构、函数类型注解、绑定及展开不改变标准库函数身份。同名用户方法按真实声明判定 |

只读函数形参可能接收实例方法。直接使用 `view.read()`，或绑定接收者。独立回调可声明为 `readonly read: (this: void) => number`。只读属性和可写属性解构的区别见 `test/subset.test.mjs` 中的 `renamed` 与 `mutable`。

批量写入按实际调用点判定。形参、对象字段、变量重新赋值及多层转发保留函数来源。包装函数使用 `call`、`apply` 和 `bind` 时，按转发后的接收对象和补丁字段检查。将同一包装函数用于普通局部函数，或向已有数据字段写入时，分别核对各次调用。

模块边界不改变以上判定。对象形参的属性、参数解构和局部闭包继续携带实参。仅返回或保存闭包时不执行写入，调用所得闭包时再检查。布尔实参确定分支不执行时不产生写入诊断。

数组和 Map 中保存的写入函数按读取时的元素检查。删除或覆盖旧函数后，后续读取使用新状态；提前取出的函数仍指向原操作。条件互斥时，写入函数的赋值不会影响另一分支。

以下写法使用同一个函数签名。判断以函数来源和实际写入键为准。

```ts
interface UpdateFunction {
  (target: object, source: object): object
}

class ScoreBoard {
  private points: number = 0
  public set score(n: number) { this.points = n }
  public read(): number { return this.points }
}

export class Update {
  private constructor() {}
  public static apply(item: ScoreBoard): void {
    const put: UpdateFunction = Object.assign
    put(item, { score: 3 })                 // 允许，写入已声明的 setter
    put(item, { read: (): number => 7 })   // 拒绝，替换方法
    const ops: UpdateFunction[] = [put]
    const saved: UpdateFunction[] = ops.slice(-1)
    ops.pop()
    Option.fromUndefined(ops.at(-1)).tapSome((write: UpdateFunction): void => {
      write(item, { read: (): number => 7 })
    })
    Option.fromUndefined(saved.at(-1)).tapSome((write: UpdateFunction): void => {
      write(item, { read: (): number => 7 }) // 拒绝，副本仍保存写入函数
    })
  }
}
```

### `list-subscript`

数值下标用于数组、元组、支持的二进制列表及其受约束类型。字典使用 `Map` 或 `ReadonlyMap` 按键取值。长度为 n 的稠密数组可写入整数下标 0 至 n，下标 n 表示追加。禁止负数、非整数、跳过元素、空洞字面量、按数值长度创建空洞数组及直接扩大长度。

写入按到达该语句的路径判断。若 `flag` 保持不变，`if (flag) xs.push(1)` 之后的 `if (flag) xs[1] = 2` 对初始空数组合法。第二次写入若无条件执行，空数组路径会跳过下标 0，须拒绝。

下标中的数值常量运算使用计算结果。例如空数组上的 `xs[1 + 1] = 4` 跳过两个元素。`slice`、`Array.from`、数组展开、`map` 和 `concat` 的结果按各自长度检查。`splice` 产生两个长度，后续对原数组的操作按编辑后的长度检查，返回数组按实际删除的元素数检查。

负偏移从当前路径的数组末尾计算。长度为 2 时，`xs.slice(-2, 1)` 取出第一个元素；长度为 3 时，结果为空。若两条路径都可达，向结果写下标 0 合法，直接写下标 1 会在空数组路径上形成空洞。

`const [first, ...rest] = xs` 在解构时取出首项并复制余下元素。`rest` 从下标 0 开始，长度为 `Math.max(0, xs.length - 1)`。之后修改任一数组不改变另一数组，提前取出的写入函数仍按原身份检查。

`reverse`、`sort`、`fill` 和 `copyWithin` 的返回值与接收数组是同一对象。通过任一引用改变长度或元素会影响另一引用。`slice`、`Array.from`、`map` 和 `concat` 的结果是独立副本。

### `read-convergence`

任何表达式的推断类型含 `null` 或 `undefined` 且该值被消费时，必须在该表达式处立即收敛。消费者包括赋值右侧、常量或变量绑定、实参、返回值、成员接收者，以及其它把该值继续交给后续运算的位置。合法出口是立刻包进 `Option.fromUndefined` 或 `Option.fromNullable`，类型已被证明不含空值，或调用返回确定类型的失败读取。禁止把可空推断直接绑定、返回、传参，也禁止用 `?.`、`??`、非空断言或与 `undefined` 比较来消化缺项。`Option.fromUndefined(xs[0]?.id)` 不够：`xs[0]` 本身已有消费者，必须先装箱。没有消费者的读取不要求装箱：表达式语句里的读取，以及 `=` 左侧的写入目标。`undefined`/`null` 字面量和 `void` 表达式不在本规则内。`for...of` 不在本规则内。装箱后的 `Option` 用 `isSome`、`match`、`tapSome` 或 `getOr` 消费。报告落在最内层尚未收敛的可空源头。

对 `Option` 的判断使用 TypeScript 在该表达式处推断的类型。比如 `if (item.isNone()) return` 之后可直接取 `item.value` 或调用 `item.get()`，再调用 `item.isSome()` 恒真，调用 `item.isNone()` 恒假。短路右侧、分支合流、循环出口、字段写入和闭包捕获遵循同一套收窄规则。重新赋入可能缺值的结果后可以再次判断。直接构造或经常量保存的 `Some`、`None` 也可确定结果。

`Option.fromUndefined` 只处理以 `undefined` 表示的缺值。输入含 `null` 时用 `Option.fromNullable`，包括同时含 `null` 和 `undefined` 的联合。可空判定也检查类型参数及泛型索引访问的约束。

## 箭头函数捕获

为避免 TSTL 生成的 Lua 闭包读到外层变量后续写入的值，箭头函数捕获遵循 Java 8 的 effectively final 原则。创建箭头时，每条可达路径都必须已给该绑定赋值，整个作用域内禁止再次赋值。先声明的 `let n: number` 可以在 `if/else` 两支各初始化一次。参数、`catch` 绑定和 `for...of` 每轮声明的变量进入作用域时已有值。

检查按词法绑定区分同名变量。箭头内外的赋值、复合赋值、解构写回和自增自减都算写入。即使回调立即执行，也适用同一规则。类型引用不产生捕获。固定引用仍可更新对象字段和数组元素，其他写入限制继续适用。

例如，计数循环中的 `i += 1` 使 `() => i` 违规。需要记录本轮下标时，在循环体内先写 `const index: number = i`，再保存 `(): number => index`。复制对象引用仍会让闭包持有该对象，需要保留字段值时应直接提取该字段。

## 异常和缺值

异常检查按类型继承关系比较声明和推导出的逸出异常。缺失检查只要求覆盖受检异常。多余检查保留重写方法需要的基类实例方法契约，即使基类的默认实现本身不抛出该异常。无方法体的签名只检查重复和已由父类覆盖的冗余标签。方法引用保留接收者的静态契约，调用时才传播。重载优先使用匹配签名自己的声明，未标注时沿用实现声明。

`test/throws-differential.test.mjs` 用固定种子生成方法体、继承关系、回调和重载。独立的异常层次模型推导预期报告，按规则、行列、消息和出现次数与 ESLint 实际结果做双向差分。

| 规则 | 接受 | 拒绝 |
| --- | --- | --- |
| `named-errors` | 具名业务异常，包括继承 `CheckedException` 或 `UncheckedException` 的自定义类型 | 直接使用裸内置错误构造器作为业务错误 |
| `checked-exceptions` | 捕获或在所属声明上用官方 JSDoc `@throws {异常类}` 覆盖全部逸出受检异常。父类异常覆盖子类。抛出 `UncheckedException` 子类不要求声明或捕获 | 漏声明受检异常、非法异常类型、顶层未处理受检异常、重写或实现扩大基类、抽象方法或接口的受检异常范围、JSDoc `import()` |
| `no-redundant-throws` | 仅声明可能逸出的受检或非受检类型 | 重复类型、已由父类覆盖的子类、已处理或不会逸出的类型 |
| `catch-dispatch` | 绑定为 `unknown`，类型分派从具体到一般，末尾 `else` 原样重抛。分支可以是受检异常、非受检异常或 `TypeError` | 错误的绑定类型、非类型分派、丢失原异常。分支顺序和受检类型覆盖由异常检查共同验证 |
| `require-fallback-reason` | 每个 `??`、`??=` 和 `getOr(...)` 在所属函数或方法声明上逐处说明 `@fallback` 理由 | 任一空值默认运算或 `getOr` 调用缺少登记、理由为空，或借用外层函数的登记 |
| `no-nested-option` | 单层 `Option<T>`，或用 `flatMap` 串联返回 `Option` 的操作。集合或具名对象隔开的不同层级可以各自缺值 | 显式声明或推断出连续的 `Option<Option<T>>`，包括 `Option.Some(option)` 和 `option.map(fn)` 中 `fn` 返回 `Option` 的情况 |
| `no-redundant-option` | 变量或字段可能写入 `None` | 变量或字段的所有赋值都保证为 `Some`，必须移除 `Option` 包装 |
| `no-redundant-option-check` | 当前位置仍可能是 `Some` 或 `None`，可以用 `isSome()`、`isNone()` 或 `tag` 区分 | 类型已收窄到单一分支，或构造结果已确定，仍做恒真或恒假的判空 |
| `no-redundant-nullable` | 存在可能缺值的赋值路径 | 变量或字段的所有赋值都非空，必须移除多余的 `null`、`undefined` 或字段 `?` 标注 |
| `no-redundant-null-check` | 比较结果仍有两种可能，如用 `typeof x === 'object'` 区分数组和 `undefined` | 非空值与 `null` 或 `undefined` 的相等、不等或大小比较。按当前位置的类型，`typeof` 与类型名的 `==`、`===`、`!=`、`!==` 比较恒真或恒假也报错。支持左右互换、`switch` 分支和 `Object.is` |
| `boolean-operands` | `!`、`&&`、`||`、`&&=`、`||=`、条件语句和三元条件都使用布尔值 | 非布尔值进入上述运算或条件，包括用真值判断做判空 |

`typeof` 检查覆盖 `object`、`function`、`string`、`number`、`boolean`、`bigint`、`symbol` 和 `undefined`。例如，数组和 `null` 的结果都是 `'object'`，两者的联合类型再判 `'object'` 就是冗余判断。若已在分支中收窄为字符串，再判 `'string'` 或 `'number'` 都会报错。

实例及静态方法、接口方法、抽象方法、构造器、访问器和重载签名统一使用官方 JSDoc `@throws {异常类}`。受检异常类继承 `CheckedException`，非受检异常类继承 `UncheckedException`。非受检异常按 Java `RuntimeException` 处理：可以抛出、可以捕获，调用方不必声明或处理；`@throws` 对非受检异常是可选说明。重载共享实现声明。构造器、访问器、对象方法、箭头和函数表达式从执行位置传递异常；构造器和访问器若写了 `@throws`，按该声明检查。接口方法和抽象方法未写则不逸出受检异常。`jsdoc/require-throws-type` 要求标签带类型。`jsdoc/no-undefined-types` 要求类型名能在当前文件解析，并把该引用计入导入和本地声明的使用。禁止在 JSDoc 中写 `import()` 或 `@import`。调用接口或抽象方法时按该签名契约传递受检异常。实现和重写不得扩大基类、抽象方法或接口已给出的受检范围，可以新增非受检异常。保存、复制或返回回调本身不执行回调。调用时检查当时可达的元素，副本后续写入与原集合分开。

| 代码形态 | 执行时机 |
| --- | --- |
| 将函数存入数组、Map 或 Set，创建闭包，工厂仅返回回调集合 | 不执行所存回调 |
| `slice()`、`Array.from(xs)`、`new Map(m)`、`new Set(s)` | 在复制处读取元素，副本和原集合之后各自更新 |
| `for (const fn of xs) fn()`、`xs.forEach(fn => fn())`、`m.get(key)?.()` | 仅传播实际调用路径上可能逸出的异常 |
| 对同一稳定布尔值取反、重复判断或提前返回 | 排除与读取位置互斥的写入，保留可能到达读取位置的写入 |
| `pop()`、`shift()`、`splice()` | 取出元素时不执行所存函数。调用取出的函数时检查它的异常，后续遍历原数组时排除已删除元素 |
| `Option.fromUndefined(xs.at(-1)).getOr(fallback)()` | 有末项的路径执行该元素，空数组路径执行缺值回调。异常声明检查实际可达的回调 |
| `const [run = fallback] = xs`、`const {run = fallback} = obj` | 缺项或值为 `undefined` 时求值默认表达式。默认值是函数引用时，调用该函数才传播其异常 |
| `(...jobs) => Option.fromUndefined(jobs[1]).tapSome(fn => fn())` | 按实参和展开元素的传入顺序绑定第 2 个回调。其余回调仅被保存 |
| `choose(flag)()` | 根据调用时的条件选择可达返回值，第二次调用才执行返回的函数 |
| `map`、`filter`、`Array.from` 的转换函数 | 转换时检查实际执行的回调。若结果元素本身是函数，在后续调用时再检查该函数。空数组不会执行元素回调 |
| `Map.set(k, fn)` 后再 `get(key)` | 后写入的相同键覆盖旧值。若进入查询的分支已确定两键不同，排除该写入。提前返回后只分析仍可达的分支 |
| `some`、`every`、`find`、`findIndex` | 按正向访问顺序到停止点为止检查回调。未知条件合并可达结果，稳定条件的多次读取取同一值 |
| `findLast`、`findLastIndex` | 按反向访问顺序到停止点为止检查回调。`find` 或 `findLast` 取出函数只表示选中元素，在后续调用选中函数时传播其异常 |
| `const run = () => Option.fromUndefined(xs[0]).tapSome(fn => fn())` | 在调用 run 时读取元素。若先把元素取出再保存，使用取出时的函数。两次独立的 `bind` 产生不同引用 |
| 遍历期间更新数组 | `forEach` 等数组方法在开始时固定访问上限，访问时读取更新后的元素。`for...of` 还能访问后来追加的元素。删除、覆盖和重排对后续读取生效 |
| `for (const [key, fn] of m)` | 按插入顺序关联键和值。更新已有键保留原位置；删除后重插排到末尾。`continue` 跳过当前项，`break` 和 `return` 停止访问后续项 |

同一工厂反复返回已有函数时保留引用身份。工厂体内每次执行箭头函数创建或 `bind` 时产生新引用。比较绑定结果时不能只比较原方法声明。循环中的退出语句只影响尚未执行的调用。

例如初值为两个元素时，`forEach` 在下标 0 调用 `pop()` 后会跳过已删除的下标 1，此时允许写入下标 1，直接写入下标 2 则形成空洞。若在下标 0 调用 `push(fn)`，新元素会计入遍历后的长度，但本次 `forEach` 不调用它。通过指向同一数组的别名执行修改也遵循该顺序。

## 验收入口

`test/aot-differential.test.mjs` 用相同的操作历史分别构造回调数组、数值数组和批量写入函数数组。每类生成 512 个程序，使用实际执行结果独立判断回调异常、空洞和方法替换。固定起始种子为 `0x57d18`。

- `npm test` 中的 `test/subset.test.mjs` 比较 TS 与 TSX 完整预设的全部诊断，包含规则、行、列、严重度和次数。自有规则的名单由插件注册表核对。
- `test/aot-flow.test.mjs` 和 `test/aot-combinations.test.mjs` 检查短路、循环、跨集合转移和负偏移。`test/aot-paths.test.mjs` 用同一批条件和复制操作交叉检查回调异常、数组空洞及方法替换。
- `test/aot-bindings.test.mjs` 检查解构时刻、剩余数组、默认值、展开实参和返回函数，分别对照执行结果与静态诊断。
- `test/aot-operations.test.mjs` 比较 ESLint 和共享编译判定的位置。`test/aot-state.test.mjs` 检查数组长度和写入。`test/aot-matrix.test.mjs` 和 `test/aot-temporal.test.mjs` 检查集合操作、回调时序和引用身份。各组共用 `test/aot-cases.mjs` 的执行对照与断言，固定种子可复现多步序列。
- `test/aot-dynamic.test.mjs` 生成具名访问、JS 对象枚举与反射、动态键、`Object.fromEntries`、`freeze`/`seal`/`groupBy`、`Object(...)`/`new Object(...)` 以及字典类型组合。固定起始种子为 `0x6d2a91`。`no-reflection` 按生成时标记的操作判定，不要求与 `StaticDispatch` 逐位置对齐。
- `test/aot-reads.test.mjs` 生成数组下标与 `at`、`find`、`findLast`、`pop`、`shift`，`Map`、`ReadonlyMap`、`WeakMap` 的 `get`，以及可选链、绑定、传参、返回和赋值等可空消费，核对立刻装箱、元组收窄和未收敛读取。固定起始种子为 `0x51c0e7`。
- 同一测试以 `0x83be29d1` 为种子，覆盖多成员联合的非空、仅 `null`、仅 `undefined` 和两者并存组合，验证直接返回、泛型约束、泛型索引访问和分支中的装箱行为与诊断位置。
- 独立规则用例可用独立函数等输入隔离某项语义。整个文件是否合规以完整预设的结果为准。语法模式不提供依赖 TypeScript Program 的检查。
