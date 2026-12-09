#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { buildPkg } = require('./pkg.js');

const args = process.argv.slice(2);

function usage() {
  console.log(`
Usage: node cli.js <image> [options]

Options:
  --title <name>    Main menu name shown on PS4 (default: Image App)
  --icon <file>     Custom icon image (icon0.png, 256x256 recommended)
  --bg <file>       Custom loading screen / background (pic0.png, 1920x1080 recommended)
  --out <file>      Output PKG path (default: <image name>.pkg)

Example:
  node cli.js photo.jpg --title "My Vacation" --out vacation.pkg
`);
}

if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
  usage();
  process.exit(0);
}

const image = args[0];
if (!fs.existsSync(image)) {
  console.error('Error: image file not found:', image);
  process.exit(1);
}

const titleIdx = args.indexOf('--title');
const title = titleIdx !== -1 ? args[titleIdx + 1] : 'Image App';

const iconIdx = args.indexOf('--icon');
const iconPath = iconIdx !== -1 ? args[iconIdx + 1] : null;

const bgIdx = args.indexOf('--bg');
const bgPath = bgIdx !== -1 ? args[bgIdx + 1] : null;

const outIdx = args.indexOf('--out');
let outPath;
if (outIdx !== -1) {
  outPath = args[outIdx + 1];
} else {
  const base = path.basename(image, path.extname(image));
  outPath = path.join(process.cwd(), base + '.pkg');
}

const { outPath: written, size, title: t } = buildPkg({
  title,
  iconPath,
  bgPath,
  imagePath: path.resolve(image),
  outPath: path.resolve(outPath),
});

console.log(`Built PKG: ${written}`);
console.log(`Title: ${t}`);
console.log(`Size: ${size} bytes`);
console.log('Install to a PS4 (jailbroken/homebrew) or load with a PKG loader.');
