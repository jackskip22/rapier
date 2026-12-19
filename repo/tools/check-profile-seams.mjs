import {checkProfileSeams} from './engine-census.mjs';

const {problems, scanned} = checkProfileSeams();
console.log(`check-profile-seams: ${scanned} Draw/Paint/encoder reference(s) checked across the always-bundled sources`);
if (problems.length) for (const p of problems) console.log('FAIL ' + p);
console.log(`${scanned - problems.length} passed, ${problems.length} failed`);
process.exit(problems.length ? 1 : 0);
