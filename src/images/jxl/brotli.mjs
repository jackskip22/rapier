// SPDX-License-Identifier: MIT
import {dictionaryWord} from './brotli-dictionary-word.mjs';
import {useBrotliDictionaryWord} from './brotli-read.mjs';
useBrotliDictionaryWord(dictionaryWord);
export {compressBrotli, compressBrotliSteps} from './brotli-compress.mjs';
export {decompressBrotli, decompressBrotliSteps} from './brotli-read.mjs';
