#!/usr/bin/env node
const path = require('path');
const { build, GenerationError } = require('./backend.js');

const args = process.argv.slice(2);

function usage() {
  console.log(`
Usage: node cli.js build  [options]
       node cli.js --help

Build a PS4 homebrew PKG that displays a single image when launched.

Arguments:
  IMAGE       Path to the input image (PNG, JPG, JPEG). Required.

Options:
  --title <name>    Application name shown in the PS4 main menu (default: "Image Viewer")
  --id <id>         Application identifier / Title ID (default: IMG000001). 1-12 uppercase alphanumeric chars.
  --icon <file>     Custom icon image (icon0.png, 256x256 recommended)
  --bg <file>       Custom background / loading screen (pic0.png, 1920x1080 recommended)
  --out <file>      Output PKG path (default: <id>.pkg in current directory)

Examples:
  node cli.js build photo.jpg --title "My Vacation" --id MYPIC00001 --out vacation.pkg
  node cli.js build picture.png
`);
}

if (args.includes('--help') || args.includes('-h')) {
  usage();
  process.exit(0);
}

const cmd = args[0];
if (cmd !== 'build') {
  console.error('Error: unknown command "' + (cmd || '') + '". Use "build".');
  usage();
  process.exit(2);
}

const image = args[1];
if (!image) {
  console.error('Error: no image specified.');
  usage();
  process.exit(2);
}

let title = 'Image Viewer';
let appId = 'IMG000001';
let icon = null;
let bg = null;
let out = null;

for (let i = 2; i < args.length; i++) {
  const a = args[i];
  if (a === '--title' && args[i + 1]) { title = args[++i]; }
  else if (a === '--id' && args[i + 1]) { appId = args[++i]; }
  else if (a === '--icon' && args[i + 1]) { icon = args[++i]; }
  else if (a === '--bg' && args[i + 1]) { bg = args[++i]; }
  else if (a === '--out' && args[i + 1]) { out = args[++i]; }
  else {
    console.error('Error: unknown option "' + a + '".');
    usage();
    process.exit(2);
  }
}

async function main() {
  try {
    const result = await build({ image, title, appId, icon, bg, output: out });

    console.log('');
    console.log('Build complete.');
    console.log(`  Title:    ${result.title}`);
    console.log(`  App ID:   ${result.appId}`);
    console.log(`  Content:  ${result.contentId}`);
    console.log(`  Image:    ${result.image.format} ${result.image.width}x${result.image.height}`);
    console.log(`  Package:  ${result.pkgPath}`);
    console.log(`  Size:     ${result.validation.size || 0} bytes`);
    console.log(`  Toolchain available: ${result.toolchainAvailable}`);
    console.log('');

    if (!result.toolchainAvailable) {
      console.error('NOTE: OpenOrbis PS4 toolchain not available (' + result.toolchainReason + ').');
      console.error('      The PKG was not compiled/installed. Set OO_PS4_TOOLCHAIN and retry.');
      process.exit(3);
    }

    process.exit(0);
  } catch (err) {
    if (err instanceof GenerationError) {
      console.error('');
      console.error('Build failed:');
      console.error(`  Component:  ${err.component}`);
      console.error(`  Code:       ${err.code}`);
      console.error(`  Recoverable: ${err.recoverable}`);
      console.error(`  Message:    ${err.message}`);
      if (err.details) console.error(`  Details:    ${JSON.stringify(err.details)}`);
      console.error('');
    } else {
      console.error('Build failed:', err.message);
    }
    process.exit(1);
  }
}

main();
