import test from 'node:test';
import assert from 'node:assert/strict';
import {configureHostedExportRenderer} from '../mcp/render-export.mjs';
import {stubRuntime, call} from './witnesses/_hosted-lib.mjs';

test('export {to:"clipboard"} defaults format to Markdown while explicit format:"plain" strips formatting', async () => {
  configureHostedExportRenderer();
  const env = stubRuntime();
  const marked = 'Copy **bold** and *italic*.';
  const {document} = await call(env, 'open', {text: '# Notes\n\n' + marked + '\n'});

  const byDefault = await call(env, 'export', {document, to: 'clipboard', text: marked});
  assert.equal(byDefault.outcome, 'ok', JSON.stringify(byDefault));
  assert.equal(byDefault.clipboard?.format, 'markdown');
  assert.equal(byDefault.clipboard?.text, marked);

  const asPlain = await call(env, 'export', {document, to: 'clipboard', format: 'plain', text: marked});
  assert.equal(asPlain.outcome, 'ok', JSON.stringify(asPlain));
  assert.equal(asPlain.clipboard?.format, 'plain');
  assert.equal(asPlain.clipboard?.text.trim(), 'Copy bold and italic.');
});
