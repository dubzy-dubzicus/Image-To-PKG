#include <orbis/libkernel.h>
#include <orbis/VideoOut.h>
#include <orbis/Sysmodule.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>

// stb_image - public domain image loader (https://github.com/nothings/stb)
#define STB_IMAGE_IMPLEMENTATION
#include "stb_image.h"

// Framebuffer dimensions (PS4 standard 1080p output)
#define FB_WIDTH  1920
#define FB_HEIGHT 1080
#define FB_DEPTH  4

typedef struct {
    unsigned char r, g, b, a;
} Color;

static int g_video = -1;
static unsigned int g_memSize = 0xC000000;
static int g_numBuffers = 2;
static OrbisVideoOutBufferAttribute g_attr;
static OrbisKernelEqueue g_flipQueue;
static char *g_frameBuffers[4];
static int g_activeFB = 0;
static int g_frameBufferSize = 0;
static int g_frameBufferCount = 0;
static uintptr_t g_videoMemSP = 0;
static void *g_videoMem = NULL;
static off_t g_directMemOff = 0;
static size_t g_directMemAllocationSize = 0;

static void die(const char *msg) {
    fprintf(stderr, "FATAL: %s\n", msg);
    sceKernelExitProcess(0);
}

static int init_video(void) {
    int rc = sceSysmoduleLoadModule(ORBIS_SYSMODULE_INTERNAL_VIDEO_OUT);
    if (rc < 0) { fprintf(stderr, "sceSysmoduleLoadModule VIDEO_OUT failed: 0x%x\n", rc); return -1; }

    rc = sceVideoOutInit(0);
    if (rc < 0) { fprintf(stderr, "sceVideoOutInit failed: 0x%x\n", rc); return -1; }

    g_video = sceVideoOutCreateConfiguration(0);
    if (g_video < 0) { fprintf(stderr, "sceVideoOutCreateConfiguration failed: 0x%x\n", g_video); return -1; }

    memset(&g_attr, 0, sizeof(g_attr));
    g_attr.size = sizeof(OrbisVideoOutBufferAttribute);
    g_attr.width = FB_WIDTH;
    g_attr.height = FB_HEIGHT;
    g_attr.pixelFormat = ORBIS_VIDEO_OUT_PIXEL_FORMAT_X8R8G8B8_8888;
    g_attr.pitch = FB_WIDTH * FB_DEPTH;

    rc = sceVideoOutConfigureBuffer(0, g_video, &g_attr, ORBIS_VIDEO_OUT_CONFIGURE_BUFFER_NATIVE);
    if (rc < 0) { fprintf(stderr, "sceVideoOutConfigureBuffer failed: 0x%x\n", rc); return -1; }

    rc = sceKernelEqueueCreate(&g_flipQueue);
    if (rc < 0) { fprintf(stderr, "sceKernelEqueueCreate failed: 0x%x\n", rc); return -1; }

    g_memSize = (FB_WIDTH * FB_HEIGHT * FB_DEPTH * g_numBuffers) + 0x10000;
    rc = sceKernelAllocateDirectMemory(&g_directMemOff, &g_directMemAllocationSize, g_memSize, 0x100000);
    if (rc < 0) { fprintf(stderr, "sceKernelAllocateDirectMemory failed: 0x%x\n", rc); return -1; }

    g_videoMemSP = g_directMemOff;
    g_videoMem = (void *)((uintptr_t)g_videoMemSP | 0xFFFF000000000000ULL);

    g_frameBufferSize = FB_WIDTH * FB_HEIGHT * FB_DEPTH;
    g_frameBufferCount = g_numBuffers;
    for (int i = 0; i < g_numBuffers; i++) {
        g_frameBuffers[i] = (char *)g_videoMem + (i * g_frameBufferSize);
    }

    rc = sceVideoOutRegisterFlipHandler(0, g_video, g_flipQueue, 0);
    if (rc < 0) { fprintf(stderr, "sceVideoOutRegisterFlipHandler failed: 0x%x\n", rc); return -1; }

    return 0;
}

static void frame_buffer_clear(Color c) {
    unsigned int *fb = (unsigned int *)g_frameBuffers[g_activeFB];
    unsigned int color = ((unsigned int)c.r << 24) | ((unsigned int)c.g << 16) | ((unsigned int)c.b << 8) | (unsigned int)c.a;
    for (int i = 0; i < FB_WIDTH * FB_HEIGHT; i++) fb[i] = color;
}

static void draw_pixel(int x, int y, Color c) {
    if (x < 0 || x >= FB_WIDTH || y < 0 || y >= FB_HEIGHT) return;
    unsigned int *fb = (unsigned int *)g_frameBuffers[g_activeFB];
    fb[y * FB_WIDTH + x] = ((unsigned int)c.r << 24) | ((unsigned int)c.g << 16) | ((unsigned int)c.b << 8) | (unsigned int)c.a;
}

static void draw_image(int texWidth, int texHeight, unsigned char *pixels, int channels, int startX, int startY) {
    // Fit image preserving aspect ratio, letterbox with black background.
    float scaleW = (float)FB_WIDTH  / (float)texWidth;
    float scaleH = (float)FB_HEIGHT / (float)texHeight;
    float scale = scaleW < scaleH ? scaleW : scaleH;

    int drawW = (int)(texWidth * scale);
    int drawH = (int)(texHeight * scale);
    int offX = (FB_WIDTH - drawW) / 2;
    int offY = (FB_HEIGHT - drawH) / 2;

    // Clear background to black
    Color black = {0, 0, 0, 0xff};
    frame_buffer_clear(black);

    // Convert stb_image (RGBA) to framebuffer layout (X8R8G8B8_8888 = A R G B in memory little endian)
    for (int y = 0; y < drawH; y++) {
        int srcY = (int)((float)y / (float)drawH * (float)texHeight);
        for (int x = 0; x < drawW; x++) {
            int srcX = (int)((float)x / (float)drawW * (float)texWidth);
            int idx = (srcY * texWidth + srcX) * channels;
            unsigned char r = pixels[idx];
            unsigned char g = pixels[idx + 1];
            unsigned char b = pixels[idx + 2];
            unsigned char a = (channels == 4) ? pixels[idx + 3] : 0xff;

            // Premultiply not needed; write A R G B
            unsigned int color = ((unsigned int)a << 24) | ((unsigned int)r << 16) | ((unsigned int)g << 8) | (unsigned int)b;
            unsigned int *fb = (unsigned int *)g_frameBuffers[g_activeFB];
            fb[(offY + y) * FB_WIDTH + (offX + x)] = color;
        }
    }
}

static void submit_flip(int frameID) {
    sceVideoOutFlip(0, g_video, g_frameBuffers[g_activeFB]);
    sceKernelEqueueWait(g_flipQueue, &frameID, NULL, NULL);
}

static void frame_wait(int frameID) {
    sceKernelEqueueWait(g_flipQueue, &frameID, NULL, NULL);
}

static void frame_buffer_swap(void) {
    g_activeFB = (g_activeFB + 1) % g_frameBufferCount;
}

int main(int argc, char *argv[]) {
    setvbuf(stdout, NULL, _IONBF, 0);

    const char *imagePath = "/app0/assets/image.png";
    if (argc > 1) imagePath = argv[1];

    if (init_video() < 0) {
        die("Failed to initialize video output");
    }

    int width, height, channels;
    unsigned char *pixels = stbi_load(imagePath, &width, &height, &channels, 0);
    if (!pixels) {
        die("Failed to load bundled image");
    }

    int frameID = 0;
    for (;;) {
        draw_image(width, height, pixels, channels, 0, 0);
        submit_flip(frameID);
        frame_wait(frameID);
        frame_buffer_swap();
        frameID++;
    }

    stbi_image_free(pixels);
    return 0;
}
