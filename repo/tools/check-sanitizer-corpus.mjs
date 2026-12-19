import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {checkSVGPreservation} from './corpus/svg-preservation.mjs';
import {checkHostileHtml} from './corpus/hostile-html.mjs';

export {checkSVGPreservation, checkHostileHtml};
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await checkSVGPreservation();
  for (const failure of result.failures) console.error(JSON.stringify(failure, null, 2));
  console.log(`${result.cases - result.failures.length} passed, ${result.failures.length} failed; clean SVG preservation: ${result.seeds.length} fixed seeds × ${result.casesPerSeed}, ${result.retained} retained, ${result.deepCases} extra cases, ${result.ms} ms`);
  const hostile = checkHostileHtml();
  for (const failure of hostile.failures) console.error(JSON.stringify(failure, null, 2));
  console.log(`${hostile.cases - hostile.failures.length} hostile cases passed, ${hostile.failures.length} failed (inert port; the browser's remote-content hooks are checked in the built page)`);
  process.exitCode = result.failures.length || hostile.failures.length ? 1 : 0;
}
