/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createVscodeMock } from './vscode-mock';

vi.mock('vscode', () => createVscodeMock());

import type { GitRepository } from '../vscode/github-pull-requests/git-provider-types';
import { GitProviderFixture } from './git-provider-fixture';
import type { TestRepo } from './test-repo';

describe.each([{ colocate: true }, { colocate: false }])('Git branches of jj (colocate: $colocate)', ({ colocate }) => {
    let fixture: GitProviderFixture;
    let repo: TestRepo;
    let repository: GitRepository;

    beforeEach(async () => {
        fixture = new GitProviderFixture({ colocate });
        repo = fixture.repo;
        repository = await fixture.open();
    });

    afterEach(() => fixture.dispose());

    test('checkout starts a change on the bookmark and keeps the current change', async () => {
        repo.describe('work in progress');
        repo.writeFile('draft.txt', 'draft\n');
        const current = repo.getChangeId('@');
        await repository.checkout('main');
        expect(repository.state.HEAD?.name).toBe('main');
        expect(repo.getParents('@')).toEqual([repo.getChangeId('main')]);
        expect(repo.getFileContent(current, 'draft.txt')).toBe('draft\n');
    });

    test('checkout of the current branch changes nothing', async () => {
        const current = repo.getChangeId('@');
        await repository.checkout('feature');
        expect(repo.getChangeId('@')).toBe(current);
    });

    test('checkout of a branch at the commit of HEAD only changes the name of HEAD', async () => {
        repo.bookmark('alias', 'feature');
        const current = repo.getChangeId('@');
        await repository.checkout('alias');
        expect(repository.state.HEAD?.name).toBe('alias');
        expect(repo.getChangeId('@')).toBe(current);
    });

    test('checkout accepts a commit and rejects a missing revision', async () => {
        await repository.checkout(repo.getCommitId('main'));
        expect(repo.getParents('@')).toEqual([repo.getChangeId('main')]);
        const operation = repo.getCurrentOperationId();
        await expect(repository.checkout('missing')).rejects.toThrow('missing');
        expect(repo.getCurrentOperationId()).toBe(operation);
    });

    test.each([
        { operation: 'checkout', discard: (file: string) => repository.checkout(file) },
        { operation: 'clean', discard: (file: string) => repository.clean([file]) },
    ])('$operation of a file restores only that file from HEAD', async ({ discard }) => {
        repo.writeFile('file.txt', 'edited\n');
        repo.new([], 'later');
        repo.writeFile('added.txt', 'new\n');
        repo.snapshot();
        await repository.status();
        await discard(path.join(repo.path, 'file.txt'));
        expect(repo.readFile('file.txt')).toBe('one\ntwo\n');
        expect(repo.readFile('added.txt')).toBe('new\n');
        await discard(path.join(repo.path, 'added.txt'));
        expect(repo.readFileIfExists('added.txt')).toBeUndefined();
    });

    test('discarding a rename restores the original file', async () => {
        repo.moveFile('file.txt', 'renamed.txt');
        repo.snapshot();
        await repository.status();
        await repository.clean([path.join(repo.path, 'renamed.txt')]);
        expect(repo.readFile('file.txt')).toBe('one\ntwo\n');
        expect(repo.readFileIfExists('renamed.txt')).toBeUndefined();
    });

    test('a created branch can be checked out at once', async () => {
        await repository.createBranch('topic', true, repo.getCommitId('main'));
        expect(repository.state.HEAD).toMatchObject({ name: 'topic', commit: repo.getCommitId('main') });
        await repository.createBranch('other', false, 'feature');
        expect(repository.state.HEAD?.name).toBe('topic');
        expect(repo.getCommitId('other')).toBe(repo.getCommitId('feature'));
    });

    test('a branch without a start point begins at its pushed bookmark, else at HEAD', async () => {
        repo.deleteBookmarkLocally('main');
        await repository.createBranch('main', false);
        expect(repo.getCommitId('main')).toBe(fixture.getPushedCommit('main'));
        await repository.createBranch('topic', false);
        expect(repo.getCommitId('topic')).toBe(repo.getCommitId('feature'));
    });

    test('an existing branch is not moved by creating it again', async () => {
        const main = repo.getCommitId('main');
        await expect(repository.createBranch('main', false, 'feature')).rejects.toThrow('main');
        expect(repo.getCommitId('main')).toBe(main);
    });

    test('deleting a branch keeps its commits, its remote branch and other configuration', async () => {
        const feature = repo.getCommitId('feature');
        await repository.setConfig('branch.feature.github-pr-owner-number', 'owner#project#1');
        await repository.setConfig('branch.main.github-pr-owner-number', 'owner#project#2');
        await repository.checkout('main');
        await repository.deleteBranch('feature', true);
        await expect(repository.getBranch('refs/heads/feature')).rejects.toThrow(
            "No such branch: 'refs/heads/feature'",
        );
        await expect(repository.getCommit(feature)).resolves.toMatchObject({ hash: feature });
        repo.gitPushDeleted();
        expect(fixture.getPushedCommit('feature')).toBe(feature);
        await expect(repository.getConfig('branch.feature.github-pr-owner-number')).resolves.toBe('');
        await expect(repository.getConfig('branch.main.github-pr-owner-number')).resolves.toBe('owner#project#2');
    });

    test('a branch can be deleted by its full name', async () => {
        await repository.createBranch('topic', false);
        await repository.deleteBranch('refs/heads/topic');
        await expect(repository.getBranch('topic')).rejects.toThrow('No such branch');
    });

    test('an operation refreshes the views of JJ View', async () => {
        const refreshed = vi.fn();
        fixture.onDidRefresh(refreshed);
        await repository.checkout('main');
        expect(refreshed).toHaveBeenCalled();
    });

    test('a missing branch is recognizable by the text of the error', async () => {
        await expect(repository.deleteBranch('missing', true)).rejects.toMatchObject({
            message: expect.stringContaining('No such branch'),
            stderr: expect.stringContaining('not found'),
        });
    });

    test('an upstream can have another name', async () => {
        await repository.createBranch('pr/someone/1', true, 'main');
        await repository.setBranchUpstream('pr/someone/1', 'refs/remotes/origin/feature');
        expect(repository.state.HEAD).toMatchObject({
            name: 'pr/someone/1',
            upstream: { remote: 'origin', name: 'feature' },
            ahead: 0,
            behind: 1,
        });
        await expect(repository.getConfig('branch.pr/someone/1.remote')).resolves.toBe('origin');
        await expect(repository.getConfig('branch.pr/someone/1.merge')).resolves.toBe('refs/heads/feature');
        await expect(repository.setBranchUpstream('main', 'refs/remotes/origin/missing')).rejects.toThrow('missing');
    });

    test('remotes can be added and removed', async () => {
        const url = 'https://github.com/someone/project.git';
        await repository.addRemote('someone', url);
        expect(repository.state.remotes).toContainEqual(expect.objectContaining({ name: 'someone', fetchUrl: url }));
        await repository.setConfig('remote.someone.github-pr-remote', 'true');
        await repository.setConfig('branch.feature.remote', 'someone');
        await repository.setConfig('branch.feature.merge', 'refs/heads/feature');
        await repository.setConfig('branch.feature.github-pr-owner-number', 'owner#project#1');
        await repository.removeRemote('someone');
        expect(repository.state.remotes.map(({ name }) => name)).toEqual(['origin']);
        const keys = (await repository.getConfigs()).map(({ key }) => key);
        expect(keys.filter((key) => /^(remote\.someone|branch\.feature)\./.test(key))).toEqual([
            'branch.feature.github-pr-owner-number',
        ]);
        await expect(repository.removeRemote('origin2')).rejects.toThrow('origin2');
    });
});
