# rapier for Linux

`rapier-linux` is one file with the whole app: the editor, Notes, drawing, painting, math, PDF and the JPEG XL converter. It opens its window in the Chromium-based browser you already have and works offline.

```sh
chmod +x rapier-linux
./rapier-linux --install
```

`--install` puts Rapier in your app launcher and opens Markdown files with it, unless you already chose another app for them.

## What it needs

- Linux on x86_64 with glibc 2.34 or newer, such as Ubuntu 22.04, Debian 12 or Fedora 36
- Chromium, Chrome, Brave, Edge, Vivaldi or Helium, from your distribution, as a Flatpak or as a Snap
- libcurl for Sync, which most systems have. Without it Notes shows no Sync
- For a screen reader, a browser from your distribution. Chromium as a Flatpak does not speak to one
- `xdg-desktop-portal` with the part for your desktop, for the file and folder choosers. Without it a save goes beside the open file and Rapier says where

Rapier says so when one of these is missing.

## Opening things

| Command | Opens |
|---|---|
| `rapier-linux file.md` | a file |
| `rapier-linux --new` | a new document |
| `printf '# Hello' \| rapier-linux -` | the text on standard input |
| `rapier-linux --notes` | Notes |
| `rapier-linux --draw`, `--paint`, `--jxl` | drawing, painting, the JPEG XL converter |

`--help` lists every option.

## Your files

Rapier saves in place and keeps a file's permissions. When another program has changed the file, Rapier keeps that version and asks. In a folder of notes your edit then goes into a copy beside it. A folder of notes has to be on a local disk: ext4, XFS, Btrfs, tmpfs or overlayfs.

Notes and unsaved words are in `~/.local/share/rapier`. With a Flatpak browser they are in `~/.var/app`, with a Snap in `~/snap`. Rapier stays with the browser that holds them.

`--uninstall` removes Rapier from your launcher. Your documents and notes stay.

## Sync

Sync is free. In Notes, open the settings and choose OneDrive, GitHub, S3, WebDAV or a folder on this computer. You sign in with your own browser. Your notes go to your own storage and nowhere else.

## Network

Rapier starts with the network off, and only Sync goes out, once you have chosen where. `--online` turns the network on for everything.

## Look

Light and dark follow your desktop. On Omarchy the theme's colors and font are followed as well, and a theme change shows at once.

On X11 the window's class is `rapier`. On Wayland the browser names the window, so with Chromium and Chrome its app ID is `chrome-rapier.local__rapier.html-Default`. Brave starts it with `brave` and Edge with `msedge`. A Hyprland rule for it:

```
windowrule = opacity 1 1, match:class ^(chrome-rapier\.local__rapier\.html-Default)$
```

On Omarchy `xdg-open file.md` needs `perl-file-mimeinfo` to know Markdown. The AUR package `rapier-bin` brings it.

## Building it

You need the Node version in `tools/toolchain.json`, a C compiler and GLib's development files.

```sh
RAPIER_PROFILE=reader node tools/build.mjs
node tools/build.mjs
node tools/stage-linux.mjs --single dist/linux/rapier-linux
node tools/stage-linux.mjs --verify
```

`rapier-linux.json` beside the download holds its SHA-256.
