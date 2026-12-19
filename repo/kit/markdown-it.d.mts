// SPDX-License-Identifier: MIT
import type {MarkdownParser} from './marks.mjs';
export function rapierMarkdown<T extends MarkdownParser>(md: T): T;
