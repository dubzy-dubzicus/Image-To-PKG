# Image-To-PKG

Convert an image into a PlayStation 4 package (PKG) with a custom main menu name, icon, and loading screen. When you open the app on a PS4, all there is is your image.

## Requirements

- Node.js >= 18

## Install

```bash
npm install
```

## Usage

```bash
node cli.js  [options]
```

Options:

| Option | Description | Default |
|--------|-------------|---------|
| `--title <name>` | Main menu name shown on PS4 | `Image App` |
| `--icon <file>` | Custom icon (`icon0.png`, 256x256 recommended) | generated blank icon |
| `--bg <file>` | Custom loading screen / background (`pic0.png`, 1920x1080 recommended) | generated blank background |
| `--out <file>` | Output PKG path | `<image name>.pkg` |

Example:

```bash
node cli.js photo.jpg --title "My Vacation" --out vacation.pkg
```

## How it works

Builds a minimal PKG container containing:
- `sce_sys/package/param.sfo` — app metadata with your custom title and title ID
- `sce_sys/package/icon0.png` — the icon shown in the PS4 main menu
- `sce_sys/package/pic0.png` — the background/loading screen shown when the app opens
- `content_image.bin` — your image as the app payload

The output `.pkg` can be installed on a jailbroken/homebrew PS4 or loaded with a PKG loader. The app displays your image full-screen when opened.

## Notes

This generates the PKG container structure. Official retail PS4 consoles require a valid Sony signature to install packages, so this is intended for homebrew/jailbroken consoles or PKG loaders.
