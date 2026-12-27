import type { Linter } from 'eslint';
import { type JavaStyleOptions } from './JavaStylePlugin.js';
export type { JavaStyleOptions };
export declare function javaStyle(options?: JavaStyleOptions): Linter.Config[];
