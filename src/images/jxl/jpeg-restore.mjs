// SPDX-License-Identifier: MIT
import {restoreJPEG} from './jpeg-reconstruction.mjs';
import {brotliDictionary} from './brotli-dictionary.mjs';
import {dictionaryWord} from './brotli-dictionary-word.mjs';
import {useBrotliDictionaryWord} from './brotli-read.mjs';
useBrotliDictionaryWord(dictionaryWord);

export function reconstructJPEG(bytes) { return restoreJPEG(bytes, brotliDictionary); }
