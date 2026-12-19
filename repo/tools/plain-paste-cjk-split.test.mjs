import test from 'node:test';
import assert from 'node:assert/strict';
import {
  _rapierPasteEndsSentence,
  _rapierPasteStartsSentence,
  _rapierPasteLooksProse,
  _rapierNormalizePlainTextPaste,
} from '../editor/plain-paste.mjs';

test('plain-paste handles CJK corner quotes, non-Latin sentence terminators, and compact-script multi-line prose', () => {
  assert.equal(_rapierPasteEndsSentence('これは最初の段落です。」'), true);
  assert.equal(_rapierPasteStartsSentence('「次の段落が始まります。」'), true);
  assert.equal(_rapierPasteEndsSentence('هل هذا نص عربي؟'), true);
  assert.equal(_rapierPasteEndsSentence('यह हिंदी वाक्य है।'), true);
  assert.equal(_rapierPasteEndsSentence('ይህ የአማርኛ ዓረፍተ ነገር ነው።'), true);
  assert.equal(_rapierPasteEndsSentence('ဒါကမြန်မာစာကြောင်းပါ။'), true);

  assert.equal(_rapierPasteLooksProse('한국어문장단락분리검증을위한충분히긴산문문장입니다.', 48), true);
  assert.equal(_rapierPasteLooksProse('ဒါကမြန်မာစာကြောင်းရှည်ဖြစ်ပါတယ်။', 48), true);
  assert.equal(_rapierPasteLooksProse('ይህየአማርኛዓረፍተነገርነው።', 48), true);

  const jp1 = 'これは最初の段落であり重要な背景を詳しく説明しています。」';
  const jp2 = '「ここから二つ目の段落が新しく始まります。';
  assert.equal(_rapierNormalizePlainTextPaste(jp1 + '\n' + jp2), jp1 + '\n\n' + jp2);

  const ko1 = '한국어산문붙여넣기단락분리가공백없이도정확히동작하는지확인합니다.';
  const ko2 = '두번째단락역시마침표뒤줄바꿈에서깨끗하게분리되어야합니다.';
  assert.equal(_rapierNormalizePlainTextPaste(ko1 + '\n' + ko2), ko1 + '\n\n' + ko2);

  const hi1 = 'यह पहला लंबा अनुच्छेद है जो हिंदी पूर्णविराम पर समाप्त होता है।';
  const hi2 = 'यह दूसरा लंबा अनुच्छेद है जो अगले विचार को स्पष्ट रूप से प्रस्तुत करता है।';
  assert.equal(_rapierNormalizePlainTextPaste(hi1 + '\n' + hi2), hi1 + '\n\n' + hi2);
});
