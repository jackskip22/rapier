import assert from 'node:assert/strict';
import test from 'node:test';
import {fillChangelogSection} from './changelog.mjs';

test('only the release being built receives current measurements and date', () => {
  const prefix = '# Changelog\n\n';
  const current = '## 8.2.1 (__RELEASE_DATE__)\n\n- Files save __SAVED__ percent.\n\n';
  const published = '## 8.2.0 (2026-11-04)\n\n- Smaller on 24 of 47 pages.\n\n## 8.1.0 (2026-11-01)\n\n- Faster uploads.\n';
  let calls = 0;
  const rendered = fillChangelogSection(prefix + current + published, '8.2.1', section => {
    calls++;
    assert.equal(section, current);
    return section.replaceAll('__RELEASE_DATE__', '2026-11-06').replaceAll('__SAVED__', '12')
      .replaceAll('24 of 47', '47 of 47');
  });
  assert.equal(calls, 1);
  assert.equal(rendered, prefix + '## 8.2.1 (2026-11-06)\n\n- Files save 12 percent.\n\n' + published);
});

test('an old live placeholder refuses instead of changing published history', () => {
  const source = '# Changelog\n\n## 8.2.1 (__RELEASE_DATE__)\n\n- Resume jobs.\n\n## 8.2.0 (__RELEASE_DATE__)\n\n- Smaller on __WEBP_UNDER_092__ pages.\n';
  let filled = false;
  assert.throws(() => fillChangelogSection(source, '8.2.1', () => { filled = true; }), /historical placeholder.*keep the published section/);
  assert.equal(filled, false);
  assert.throws(() => fillChangelogSection(source, '8.2.2', () => ''), /no "## 8\.2\.2" section/);
});
