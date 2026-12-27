/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createVscodeMock } from './vscode-mock';

vi.mock('vscode', () => createVscodeMock());

import { GitRefType } from '../vscode/github-pull-requests/git-provider-types';
import { GitProviderFixture } from './git-provider-fixture';
import type { TestRepo } from './test-repo';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe]);

describe.each([{ colocate: true }, { colocate: false }])('Git history of jj (colocate: $colocate)', ({ colocate }) => {
    let fixture: GitProviderFixture;
    let repo: TestRepo;

    beforeEach(() => {
        fixture = new GitProviderFixture({ colocate });
        repo = fixture.repo;
    });

    afterEach(() => fixture.dispose());

    test.each([
        { from: 'origin/main', to: 'feature' },
        { from: 'refs/remotes/origin/main', to: 'refs/heads/feature' },
        { from: 'main', to: 'HEAD' },
    ])('a range can start at $from and end at $to', async ({ from, to }) => {
        const repository = await fixture.open();
        const feature = repo.getCommitId('feature');
        const commits = await repository.log({ range: `${from}..${to}` });
        expect(commits.map(({ hash, message }) => [hash, message])).toEqual([[feature, 'feature']]);
        await expect(repository.diffBetween(from, to)).resolves.toHaveLength(1);
        await expect(repository.diffWith(from)).resolves.toHaveLength(1);
        await expect(repository.getMergeBase(from, to)).resolves.toBe(repo.getCommitId('main'));
        await expect(repository.getCommit(to)).resolves.toMatchObject({ hash: feature });
        await expect(repository.show(from, 'file.txt')).resolves.toBe('one\n');
        await expect(repository.getObjectDetails(from, 'file.txt')).resolves.toMatchObject({ size: 4 });
    });

    test('the log of a file starts at HEAD and is limited', async () => {
        const repository = await fixture.open();
        const messages = async (options: { path: string; maxEntries?: number }) =>
            (await repository.log(options)).map(({ message }) => message);
        await expect(messages({ path: 'file.txt' })).resolves.toEqual(['feature', 'base']);
        await expect(messages({ path: 'file.txt', maxEntries: 1 })).resolves.toEqual(['feature']);
        await expect(messages({ path: 'missing.txt' })).resolves.toEqual([]);
    });

    test('local branches are listed by name or by date', async () => {
        repo.new(['main'], 'newest');
        repo.bookmark('a-newest', '@');
        const repository = await fixture.open();
        const names = async (query: Parameters<typeof repository.getRefs>[0]) =>
            (await repository.getRefs(query)).map(({ name }) => name);
        await expect(names({ pattern: 'refs/heads/' })).resolves.toEqual(['a-newest', 'feature', 'main']);
        await expect(names({ pattern: 'refs/heads/', sort: 'committerdate', count: 1 })).resolves.toEqual(['a-newest']);
        await expect(repository.getBranches({ remote: false })).resolves.toContainEqual({
            type: GitRefType.Head,
            name: 'feature',
            commit: repo.getCommitId('feature'),
        });
    });

    test.each([
        { branch: 'feature', expected: ['origin/feature'] },
        { branch: 'main', expected: [] },
    ])('remote branch $branch is listed only if it contains the commit', async ({ branch, expected }) => {
        const repository = await fixture.open();
        const branches = await repository.getBranches({
            contains: repo.getCommitId('feature'),
            remote: true,
            pattern: `remotes/origin/${branch}`,
            count: 1,
        });
        expect(branches.map(({ name }) => name)).toEqual(expected);
        expect(branches.every(({ remote }) => remote === 'origin')).toBe(true);
    });

    test('references that cannot be listed are an error', async () => {
        const repository = await fixture.open();
        await expect(repository.getRefs({ pattern: 'refs/tags/' })).rejects.toThrow("'refs/tags/'");
        await expect(repository.getBranches({ remote: true })).rejects.toThrow("'refs/remotes/'");
    });

    test('images are readable byte for byte', async () => {
        repo.writeBinaryFile('image.png', PNG);
        repo.snapshot();
        const commit = repo.getCommitId('@');
        const repository = await fixture.open();
        const { object } = await repository.getObjectDetails(commit, 'image.png');
        await expect(repository.detectObjectType(object)).resolves.toEqual({ mimetype: 'image/png' });
        expect(new Uint8Array(await repository.buffer(commit, 'image.png'))).toEqual(PNG);
        const text = await repository.getObjectDetails(commit, 'file.txt');
        await expect(repository.detectObjectType(text.object)).resolves.toEqual({ mimetype: 'text/plain' });
    });
});
