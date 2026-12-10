# Image-To-PKG

Single-image PlayStation 4 homebrew package generator — one website, one backend, one generation engine.

Upload one image, configure an application name and identifier, click **Build**, and the server compiles a real PS4 homebrew application using the **OpenOrbis PS4 Toolchain** and packages it into a `.pkg`. The generated app displays your image full-screen when launched on a compatible jailbroken/homebrew PS4.

## Intended user experience

```
UPLOAD IMAGE → CONFIGURE APPLICATION → CLICK BUILD → SERVER COMPILES → VALIDATE → DOWNLOAD PKG
```

## Project structure

```
backend.js        # Shared generation engine (image validation, app gen, compile, package, job system)
server.js         # Unified Express backend + website server
cli.js            # Command-line interface (same backend as the website)
public/index.html # Website frontend (job-based async build flow)
app/              # PS4 homebrew viewer application template
  src/main.cpp    # Image viewer source (C++, stb_image decoding)
  stb_image.h     # Public-domain image decoder (PNG/JPG/etc)
  Makefile        # OpenOrbis toolchain build rules
test/             # Automated tests
Dockerfile        # Container image with OpenOrbis toolchain for Linux server
render.yaml       # Render service configuration
```

## Requirements

### Local development
- Node.js >= 18

### Server-side builds (Docker / Render)
The OpenOrbis PS4 Toolchain must be installed on the server:
- `clang` + `lld` (compile/link)
- `make`
- `.NET Core runtime` (for `PkgTool.Core` packaging)
- OpenOrbis toolchain binaries (`create-fself`, `create-gp4`, `PkgTool.Core`)
- `OO_PS4_TOOLCHAIN` environment variable pointing at the toolchain directory

See the **Dockerfile** for a self-contained server image that installs all of this automatically.

## Usage

### Website (recommended)

```bash
npm install
npm start          # or: npm run web
# open http://localhost:3000
```

1. Upload a PNG/JPG/JPEG image (preview shows filename, size, dimensions).
2. Enter the app name (shown in the PS4 main menu) and application identifier (Title ID, 1–12 uppercase alphanumeric).
3. Optionally upload a custom icon (`icon0.png`) and loading screen (`pic0.png`).
4. Click **Build PKG**.
5. The server compiles the application and packages it; poll the progress automatically.
6. Download the generated `.pkg`.

### CLI

```bash
node cli.js build photo.jpg --title "My Vacation" --id MYPIC00001 --out vacation.pkg
```

Options:

| Option | Description | Default |
|--------|-------------|---------|
| `--title <name>` | App name shown in PS4 main menu | `Image Viewer` |
| `--id <id>` | Application identifier / Title ID | `IMG000001` |
| `--icon <file>` | Custom icon (256x256 recommended) | generated blank icon |
| `--bg <file>` | Custom loading screen (1920x1080 recommended) | generated blank background |
| `--out <file>` | Output PKG path | `<id>.pkg` |

The CLI uses the **same backend** as the website (`backend.js`).

## API (unified backend)

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/` | GET | Serve website frontend |
| `/api/health` | GET | Server + toolchain health |
| `/api/build` | POST (multipart) | Create a build job; returns `jobId` |
| `/api/build/:id` | GET | Get build job status / logs |
| `/api/download/:id` | GET | Download completed PKG |

Build jobs run asynchronously in isolated temp directories. Statuses: `queued` → `validating` → `preparing_image` → `generating_app` → `compiling` → `preparing_package` → `validating_package` → `completed`/`failed`.

## Render deployment

The project is prepared for deployment on Render via Docker.

**Important:** Render's free tier does **not** support Docker deploys and has ~512 MB RAM with an ephemeral filesystem. OpenOrbis compilation (clang + lld + toolchain extraction) needs more memory and persistent toolchain files, so a **paid Render plan** (e.g. "starter") or self-hosted Docker is required for reliable builds.

### Deploy steps

1. Push this repository to GitHub.
2. In Render, create a **Web Service** → connect the repo → choose **Docker** as the runtime.
3. Render uses the provided `Dockerfile` and `render.yaml`.
4. Required environment variables are set inside the Dockerfile (`OO_PS4_TOOLCHAIN`, `PORT`). Render supplies `PORT` automatically.
5. Health check: `GET /api/health` — confirms `toolchainAvailable: true` when the OpenOrbis toolchain is installed.
6. After deploy, open the service URL, upload an image, and build.

### Generated file retention

Render's filesystem is ephemeral. Generated PKGs live in the container's temp directory and are available for download immediately after a successful build, but they **do not survive a redeploy or restart**. Download promptly.

## Application behavior (generated PS4 viewer)

- Displays exactly one bundled image full-screen.
- Preserves the image's aspect ratio (letterboxed on black).
- Supports landscape and portrait images.
- Works offline after installation — no network needed.
- Exits via the PS4 controller.

## Package compatibility

The generator produces a **homebrew** package for compatible jailbroken/homebrew PS4 consoles (installed via Debug Menu / PKG loader). It does **not** produce a Sony-signed retail package, so it will **not** install on an unmodified retail PS4. Sony signing keys are required for that and are not part of this tool.

## Testing

```bash
npm test
```

Tests cover image validation (PNG/JPG, corrupt, oversized, empty), config validation (title, app ID), toolchain detection, and the full build job flow (degraded mode when no toolchain is installed).

Actual installation and execution on a real PS4 must be tested separately in a compatible jailbroken environment.

## License

Application generator and website are provided as-is. `stb_image.h` is public domain / MIT. OpenOrbis toolchain is GPLv3 (see its repository).
