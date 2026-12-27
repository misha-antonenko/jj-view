/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { JjService, NO_OP_LOGGER } from '../core/jj-service';
import { TestRepo } from './test-repo';

describe('JjService.annotateFile', () => {
    let repo: TestRepo;
    let jj: JjService;

    beforeEach(() => {
        repo = new TestRepo();
        repo.init();
        jj = new JjService(repo.path, NO_OP_LOGGER);
    });

    afterEach(async () => {
        await jj.dispose();
    });

    test('attributes each line to the change that introduced it', async () => {
        repo.describe('add "file"\n\nbody');
        repo.writeFile('dir/a file.txt', 'first\n\n{"quoted"} \\ ünï\n');
        repo.new([], 'edit file');
        repo.writeFile('dir/a file.txt', 'first\n\n{"quoted"} \\ ünï\nlast');
        await jj.status();

        const annotations = await jj.annotateFile(path.join(repo.path, 'dir', 'a file.txt'));

        expect(annotations.map(({ content, summary }) => [content, summary])).toEqual([
            ['first', 'add "file"'],
            ['', 'add "file"'],
            ['{"quoted"} \\ ünï', 'add "file"'],
            ['last', 'edit file'],
        ]);
        for (const { author_name, author_timestamp } of annotations) {
            expect(author_name).not.toBe('');
            expect(Date.parse(author_timestamp)).not.toBeNaN();
        }
    });

    test.each([
        ['empty file', '', []],
        ['CRLF line endings', 'a\r\nb\r\n', ['a', 'b']],
    ])('handles %s', async (_, fileContent, expected) => {
        repo.writeFile('file.txt', fileContent);
        await jj.status();

        const annotations = await jj.annotateFile(path.join(repo.path, 'file.txt'));

        expect(annotations.map(({ content }) => content)).toEqual(expected);
    });

    test('rejects for an untracked file', async () => {
        await expect(jj.annotateFile(path.join(repo.path, 'missing.txt'))).rejects.toThrow();
    });
});
