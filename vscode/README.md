# Rapier - Markdown Editor & Art

Write your Markdown files in [Rapier](https://rapier.website) inside VS Code: the same editor as the site.

Rapier is also a free [Android app](https://play.google.com/store/apps/details?id=app.rapier&referrer=utm_source%3Dvscode-rapier).

- **Formatted or source.** Write in the formatted view. Ctrl+/ shows the source.
- **Everything in the file.** Drawings, watercolors, tables, checklists, math, Mermaid diagrams, comments, find and replace, compare.
- **The file is unchanged except for your edits.** VS Code saves it. Line endings, the byte order mark and the final
  newline stay as they were.
- **Pictures.** Relative pictures in your workspace show in place, including JPEG XL. A picture you paste or drop is saved next to the file.
- **Agents in VS Code.** Offers Rapier's tools (`rapier-read`, `rapier-edit`, `rapier-undo`, `rapier-show`, `rapier-feedback`) to VS Code's chat agents on the file open in Rapier.

## Open a file in Rapier

- Right-click a Markdown file and choose **Open in Rapier**, use the Rapier button in the editor's title bar, or run **Rapier: Open in Rapier** from the Command Palette.
- Or **Open With… > Rapier**.
- To open every Markdown file in Rapier, add this to your settings:

  ```json
  "workbench.editorAssociations": {"*.md": "rapier.markdown"}
  ```

## Saving, Undo and keys

- An edit in Rapier is an edit of the file in VS Code. Save, Revert and unsaved changes work as for any file.
- A change made elsewhere, in another editor or by Git, shows in Rapier where you were.
- Undo and Redo are Rapier's, from its keys and from VS Code's Undo and Redo.

| Keys in Rapier | Do |
|---|---|
| Ctrl+B, Ctrl+I | Bold, italic |
| Ctrl+S | Save |
| Ctrl+Z, Ctrl+Shift+Z | Undo, redo |
| Ctrl+Shift+/ | Rapier's other keys |
| Ctrl+P, Ctrl+Shift+P, F1, Ctrl+K chords, Ctrl+W, Ctrl+Tab, Ctrl+N, Ctrl+O, Ctrl+J, Ctrl+\`, Ctrl+, | VS Code's, as everywhere |

On a Mac, Cmd for Ctrl.

## License

Rapier is licensed under AGPL-3.0-only. For other terms, see
[LICENSING.md](https://github.com/jackskip22/rapier/blob/main/docs/LICENSING.md).
