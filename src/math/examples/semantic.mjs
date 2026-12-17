// SPDX-License-Identifier: MIT
import {parse, toMathML} from '../dist/mathml.mjs';

const source = String.raw`\frac{12.5}{\sqrt[3]{x^2+1}}`;
const result = toMathML(source, {displayMode: true});
if (result.status === 'refused') throw new Error(result.errors.map(error => error.message).join('; '));
console.log(result.mathml);
console.log(JSON.stringify({status: result.status, metrics: result.metrics, tree: parse(source)}));
