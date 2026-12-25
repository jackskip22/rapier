# Will

Mark the words in a document that an AI agent should leave alone.

```text
 <!-- will/1 keep -->
 The rent is $420 per week.
 <!-- /will -->
```

- `keep`: these words stay exactly as they are.
- `append`: these words stay, and new ones may be added after them.

Everything else is open. The marks are part of the file, so they go wherever it goes, and nobody sees them on the page. In Word each mark is a paragraph of hidden text. In a PDF it is a line of invisible text, between the lines it stood between. A program that makes a PDF anew can lose the marks.

Each mark is a line of its own, written exactly like this, with nothing before it. (They are indented here so this page isn't marked.) Marks come in pairs and never inside each other. A line written any other way is no mark, and neither is one shown inside a ``` or ~~~ code block. If an opening mark has no end, leave the whole document as it is.

**For an agent:** change nothing between `keep` and `/will`. Under `append`, add only after the last line. Leave the marks where they are, also when you make the file again. If the person asks you to change marked words, do it and tell them the words were marked.

Older files may say `edit`, or have words after the mark, like `keep: the agreed price`. `edit` protects nothing, and the extra words change nothing.

[`will.mjs`](https://github.com/jackskip22/will/blob/main/will.mjs) reads the marks and says whether a change respects them. [Rapier](https://rapier.website) uses it to turn down an agent's edit of marked words.

```js
import {evaluateWill} from './will.mjs';
evaluateWill(text, [{pos: 33, removed: '$420', inserted: '$400'}]).outcome; // 'refused'
```
