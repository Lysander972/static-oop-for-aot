import type { Linter } from 'eslint';
import { createPlugin, type StaticOopOptions } from './StaticOopPlugin.js';
export type { StaticOopOptions };
export { pluginNamespace, StaticDispatch } from './StaticDispatch.js';
export declare function staticOop(options?: StaticOopOptions): Linter.Config[];
declare const eslintPlugin: ReturnType<typeof createPlugin> & {
    configs: {
        recommended: Linter.Config[];
    };
};
export default eslintPlugin;
