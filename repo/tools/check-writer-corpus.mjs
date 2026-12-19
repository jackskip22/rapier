import {runDocxCorpus} from './witnesses/_writer-corpus.mjs';
import {runHtmlCorpus} from './witnesses/_writer-html.mjs';
for(const [name,run] of [['docx-corpus',runDocxCorpus],['html-export-corpus',runHtmlCorpus]]) {
  try { const facts=await run();console.log(name+': '+JSON.stringify(facts));if(facts.failures?.length)process.exitCode=1; }
  catch(error) { console.error(name+': '+String(error.stack||error));process.exitCode=1; }
}
