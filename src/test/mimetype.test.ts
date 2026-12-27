/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, test } from 'vitest';
import { detectMimetype } from '../core/mimetype';

const bytes = (...content: (number | string)[]) =>
    Uint8Array.from(content.flatMap((part) => (typeof part === 'string' ? [...Buffer.from(part, 'latin1')] : [part])));

describe('detectMimetype', () => {
    test.each([
        { mimetype: 'image/png', content: bytes(0x89, 'PNG\r\n\x1a\n') },
        { mimetype: 'image/jpeg', content: bytes(0xff, 0xd8, 0xff, 0xe0) },
        { mimetype: 'image/gif', content: bytes('GIF89a') },
        { mimetype: 'image/webp', content: bytes('RIFF', 1, 2, 0, 0, 'WEBPVP8 ') },
        { mimetype: 'image/bmp', content: bytes('BM', 1, 0, 0, 0) },
        { mimetype: 'image/tiff', content: bytes('II*', 0) },
        { mimetype: 'image/tiff', content: bytes('MM', 0, '*') },
        { mimetype: 'application/octet-stream', content: bytes('RIFF', 1, 2, 0, 0, 'WAVE') },
        { mimetype: 'text/plain', content: bytes('BMW is a text') },
        { mimetype: 'text/plain', content: bytes() },
    ])('$mimetype', ({ mimetype, content }) => {
        expect(detectMimetype(content)).toBe(mimetype);
    });
});
