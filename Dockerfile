# Image-To-PKG — unified web application with OpenOrbis PS4 toolchain.
# Builds PS4 homebrew PKGs server-side from an uploaded image.
#
# Optimized for low-memory (512 MB) container environments (e.g. Render).
#
# Deploy: docker build -t image-to-pkg .  &&  docker run -p 3000:3000 image-to-pkg
# Render: use this Dockerfile with a Render Web Service (Docker deployment, paid plan).

FROM node:20-slim

# Prevent interactive prompts during apt installs.
ENV DEBIAN_FRONTEND=noninteractive

# OpenOrbis toolchain installation directory inside the container.
ENV OO_PS4_TOOLCHAIN=/opt/openorbis
# Make the toolchain tools available on PATH.
ENV PATH=$OO_PS4_TOOLCHAIN/bin/linux:$PATH

WORKDIR /app

# ------------------------------------------------------------
# 1. Operating-system + build dependencies (lean set).
#    clang + lld: compile/link the PS4 homebrew application.
#    make: drive the Makefile build.
#    tar / ca-certificates / curl / xz-utils: fetch & extract toolchain.
#    (git, python3 dropped: not needed when using the release tarball directly.)
# ------------------------------------------------------------
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        clang \
        lld \
        make \
        tar \
        ca-certificates \
        curl \
        xz-utils \
    && rm -rf /var/lib/apt/lists/* \
    && apt-get clean

# ------------------------------------------------------------
# 2. .NET Core runtime.
#    Required by PkgTool.Core (LibOrbisPkg packaging tool) per OpenOrbis docs.
#    Installed from Microsoft's official dotnet-install script.
# ------------------------------------------------------------
RUN curl -sSL https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh \
    && chmod +x /tmp/dotnet-install.sh \
    && /tmp/dotnet-install.sh --channel 6.0 --runtime dotnet --install-dir /usr/share/dotnet \
    && ln -s /usr/share/dotnet/dotnet /usr/local/bin/dotnet \
    && rm -f /tmp/dotnet-install.sh

ENV DOTNET_ROOT=/usr/share/dotnet
ENV PATH=$PATH:/usr/share/dotnet

# ------------------------------------------------------------
# 3. OpenOrbis PS4 Toolchain (pre-built Linux release).
#    Release v0.5.4 provides toolchain-llvm-18.tar.gz (contains clang, lld,
#    create-fself, create-gp4, PkgTool.Core for Linux).
# ------------------------------------------------------------
ARG TOOLCHAIN_URL=https://github.com/OpenOrbis/OpenOrbis-PS4-Toolchain/releases/download/v0.5.4/toolchain-llvm-18.tar.gz
RUN mkdir -p /opt/openorbis \
    && curl -sSL -o /tmp/toolchain.tar.gz "$TOOLCHAIN_URL" \
    && tar -xzf /tmp/toolchain.tar.gz -C /opt/openorbis \
    && rm -f /tmp/toolchain.tar.gz

# Verify the key toolchain binaries are present after extraction.
RUN test -x "$OO_PS4_TOOLCHAIN/bin/linux/create-fself" \
    && test -x "$OO_PS4_TOOLCHAIN/bin/linux/create-gp4" \
    && test -f "$OO_PS4_TOOLCHAIN/bin/linux/PkgTool.Core" \
    && echo "OpenOrbis toolchain installed at $OO_PS4_TOOLCHAIN"

# ------------------------------------------------------------
# 4. Node application dependencies (production only).
#    sharp downloads a prebuilt libvips binary (no native compile at runtime).
# ------------------------------------------------------------
COPY package.json package-lock.json ./
RUN npm install --omit=dev

# ------------------------------------------------------------
# 5. Application source.
# ------------------------------------------------------------
COPY . .

# Render provides the PORT environment variable.
ENV PORT=3000
EXPOSE 3000

# ------------------------------------------------------------
# 6. Start the unified web server.
# ------------------------------------------------------------
CMD ["node", "server.js"]
