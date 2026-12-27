/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

const START_LENGTH = 16;

const IMAGE_FORMATS: Readonly<Record<string, (start: string) => boolean>> = {
    'image/png': (start) => start.startsWith('\x89PNG\r\n\x1a\n'),
    'image/jpeg': (start) => start.startsWith('\xff\xd8\xff'),
    'image/gif': (start) => start.startsWith('GIF87a') || start.startsWith('GIF89a'),
    'image/webp': (start) => start.startsWith('RIFF') && start.startsWith('WEBP', 8),
    'image/bmp': (start) => start.startsWith('BM') && start.includes('\0'),
    'image/tiff': (start) => start.startsWith('II*\0') || start.startsWith('MM\0*'),
};

/** Content that is not a known image is `text/plain`, or `application/octet-stream` if it contains a zero byte. */
export function detectMimetype(content: Uint8Array): string {
    const start = String.fromCharCode(...content.subarray(0, START_LENGTH));
    const image = Object.entries(IMAGE_FORMATS).find(([, matches]) => matches(start));
    return image?.[0] ?? (content.includes(0) ? 'application/octet-stream' : 'text/plain');
}
