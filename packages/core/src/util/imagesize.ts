// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// Reads the pixel size of an image from the first bytes of its file, so a
// pushed image can carry the size Confluence needs to show it at text width.

/**
 * TEXT_WIDTH is the width in pixels of Confluence's text column: the editor
 * shows a newly added image no wider than this, and a click opens it full size.
 */
export const TEXT_WIDTH = 760;

/** ImageSize is an image's size in pixels. */
export interface ImageSize {
    width: number;
    height: number;
}

/**
 * imageSize returns the pixel size of a PNG, GIF, JPEG, or WebP file, or null
 * for any other format or a file too short to hold its size.
 */
export function imageSize(b: Uint8Array): ImageSize | null {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const size = pngSize(b, v) ?? gifSize(b, v) ?? jpegSize(b, v);
    return size ?? webpSize(b, v);
}

function ascii(b: Uint8Array, at: number, text: string): boolean {
    if (b.length < at + text.length) return false;
    for (let i = 0; i < text.length; i++) {
        if (b[at + i] !== text.charCodeAt(i)) return false;
    }
    return true;
}

function sized(width: number, height: number): ImageSize | null {
    return width > 0 && height > 0 ? { width, height } : null;
}

function pngSize(b: Uint8Array, v: DataView): ImageSize | null {
    if (b.length < 24 || b[0] !== 0x89 || !ascii(b, 1, "PNG")) return null;
    if (!ascii(b, 12, "IHDR")) return null;
    return sized(v.getUint32(16), v.getUint32(20));
}

function gifSize(b: Uint8Array, v: DataView): ImageSize | null {
    if (b.length < 10 || !ascii(b, 0, "GIF8")) return null;
    return sized(v.getUint16(6, true), v.getUint16(8, true));
}

// A JPEG holds its size in a start-of-frame segment (SOF0–SOF15, except the
// DHT, JPG, and DAC markers C4, C8, and CC); every other segment is skipped.
function jpegSize(b: Uint8Array, v: DataView): ImageSize | null {
    if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
    let at = 2;
    while (at + 9 < b.length) {
        if (b[at] !== 0xff) return null;
        const marker = b[at + 1] ?? 0;
        if (marker === 0xff) {
            at++;
            continue;
        }
        const isSof =
            marker >= 0xc0 &&
            marker <= 0xcf &&
            marker !== 0xc4 &&
            marker !== 0xc8 &&
            marker !== 0xcc;
        if (isSof) {
            return sized(v.getUint16(at + 7), v.getUint16(at + 5));
        }
        at += 2 + v.getUint16(at + 2);
    }
    return null;
}

function webpSize(b: Uint8Array, v: DataView): ImageSize | null {
    if (b.length < 30 || !ascii(b, 0, "RIFF") || !ascii(b, 8, "WEBP")) {
        return null;
    }
    if (ascii(b, 12, "VP8 ")) {
        return sized(
            v.getUint16(26, true) & 0x3fff,
            v.getUint16(28, true) & 0x3fff,
        );
    }
    if (ascii(b, 12, "VP8L")) {
        const bits = v.getUint32(21, true);
        return sized((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
    }
    if (ascii(b, 12, "VP8X")) {
        const w = (b[24] ?? 0) | ((b[25] ?? 0) << 8) | ((b[26] ?? 0) << 16);
        const h = (b[27] ?? 0) | ((b[28] ?? 0) << 8) | ((b[29] ?? 0) << 16);
        return sized(w + 1, h + 1);
    }
    return null;
}
