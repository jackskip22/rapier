# What the picture reader answers

The one shape every surface builds on. `images/ocr.mjs` makes it, `completeReading` there refuses anything less, and it is what the
cache keeps. On the page, `await _rapierOcrReading(url)` gives it, or null while the plug-in is not installed, the picture is not
readable or the reader was closed meanwhile.

```ts
type Reading = {
  width: number; height: number;  // the pixels that were read: the picture's own, its longer side at most 2048
  lines: Line[];                  // in reading order. Empty when the picture holds no words
  unfinished?: true;              // the larger reader was not here yet and some lines are in doubt. Asked again later, the answer is better
};
type Line = {
  text: string;                   // never empty, no space at either end
  score: number;                  // confidence, 0 to 1: the mean over its characters. Under .5 a line is left out
  quad: [Point, Point, Point, Point]; // corners as the words read: top left, top right, bottom right, bottom left
  spans: [number, number][];      // one per UTF-16 unit of text: where it starts and ends along the line, 0 to 1
};
type Point = [number, number];    // fractions of width and height. A corner may lie a little outside 0 to 1
```

- **Corners.** They turn with the line: for vertical writing "top left" is where the reading starts. A line's height in pixels is the
  distance from corner 0 to corner 3, each scaled by width and height first.
- **Spans.** Exact to about a sixth of the line's height. `pictureMarks(reading, words)` turns words into quads.
- **Reading order.** Rows from top to bottom, each from left to right. Pieces far apart on one row are lines of their own, so a
  receipt's item and its price, or two table cells, arrive as neighbors. Columns are not known: two columns of text come interleaved,
  row by row. A caller that needs columns sorts by the corners.

## Not said yet

These are not in the answer. A caller must not expect them, and treats a missing field as unknown.

- `handwriting: boolean` per line. The models do not say it, and which of them read a line is no proof.
- `script` per line, such as `"Latn"`, `"Hani"`, `"Hang"` or `"Cyrl"`. The letters of `text` already tell it. The language itself is not known.
- Characters' own confidence, only the line's.
- Tick boxes, rules, arrows, tables and headings: only words are found.
