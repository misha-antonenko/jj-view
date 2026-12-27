/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createVscodeMock } from './vscode-mock';

vi.mock('vscode', () => createVscodeMock());

import * as vscode from 'vscode';
import { CodeForgeRegistry } from '../core/code-forge-registry';
import { JjRepositoryManager } from '../core/jj-repository-manager';
import { Uri } from '../core/uri-utils';
import { GitChangeStatus, type GitRepositoryReads } from '../vscode/github-pull-requests/git-provider-types';
import { JjGitProvider } from '../vscode/github-pull-requests/jj-git-provider';
import { FakeHostEnvironment } from './fake-host-environment';
import { TestRepo } from './test-repo';
import { accessPrivate, createMock, createMockLogOutputChannel } from './test-utils';

const REMOTE_URL = 'https://github.com/owner/project.git';

function runConcurrently(repo: TestRepo, operation: string, command: string[]): void {
    const exec = accessPrivate<(args: string[]) => unknown>(repo, 'exec');
    exec.call(repo, [...command, '--at-operation', operation]);
}

describe.each([{ colocate: true }, { colocate: false }])('JjGitProvider (colocate: $colocate)', ({ colocate }) => {
    let repo: TestRepo;
    let repositoryManager: JjRepositoryManager;
    let provider: JjGitProvider;

    beforeEach(() => {
        repo = new TestRepo();
        repo.init({ colocate });
        repo.describe('base');
        repo.writeFile('file.txt', 'one\ntwo\n');
        repo.bookmark('main', '@');
        repo.new([], 'feature');
        repo.writeFile('file.txt', 'one\nchanged\n');
        repo.bookmark('feature', '@');

        const host = new FakeHostEnvironment();
        host.workspace.addFolder(Uri.file(repo.path));
        const logger = createMockLogOutputChannel();
        repositoryManager = new JjRepositoryManager(new CodeForgeRegistry(), logger, host);
        provider = new JjGitProvider(repositoryManager, logger);
        vi.mocked(vscode.extensions.getExtension).mockReturnValue(undefined);
    });

    afterEach(async () => {
        provider.dispose();
        await repositoryManager.dispose();
        repo.dispose();
    });

    async function openRepository(): Promise<GitRepositoryReads> {
        await repositoryManager.maybeRegisterRepositoryContainingUri(Uri.file(repo.path));
        await provider.openExisting();
        await vi.waitFor(() => expect(provider.repositories).toHaveLength(1));
        return provider.repositories[0];
    }

    test('HEAD is the bookmark of the working copy', async () => {
        const { state } = await openRepository();
        expect(state.HEAD).toMatchObject({ name: 'feature', commit: repo.getCommitId('feature') });
        expect(state.workingTreeChanges).toEqual([]);
    });

    test('changes above the nearest bookmark are uncommitted changes', async () => {
        repo.new([], 'follow-up');
        repo.writeFile('added.txt', 'new\n');
        repo.snapshot();
        const { state } = await openRepository();
        expect(state.HEAD).toMatchObject({ name: 'feature', commit: repo.getCommitId('feature') });
        expect(state.workingTreeChanges.map(({ uri, status }) => [uri.fsPath, status])).toEqual([
            [path.join(repo.path, 'added.txt'), GitChangeStatus.IndexAdded],
        ]);
    });

    test('HEAD has no branch when unrelated bookmarks are equally near', async () => {
        repo.new(['main'], 'other');
        repo.bookmark('other', '@');
        repo.new(['feature', 'other'], 'merge');
        const { state } = await openRepository();
        expect(state.HEAD?.name).toBeUndefined();
        expect(state.HEAD?.commit).toMatch(/^[0-9a-f]{40}$/);
    });

    test('HEAD follows the working copy', async () => {
        const repository = await openRepository();
        const stateChanged = vi.fn();
        repository.state.onDidChange(stateChanged);
        repo.edit('main');
        await repositoryManager.repositories[0].refresh({ reason: 'test' });
        await vi.waitFor(() => expect(repository.state.HEAD?.name).toBe('main'));
        expect(stateChanged).toHaveBeenCalled();
    });

    test.each([
        { relation: 'in sync', unpushedCommits: 0 },
        { relation: 'ahead', unpushedCommits: 1 },
    ])('a pushed bookmark that is $relation has an upstream', async ({ unpushedCommits }) => {
        const remote = new TestRepo();
        remote.init({ colocate: true });
        repo.addRemote('origin', path.join(remote.path, '.git'));
        repo.config('remotes.origin.auto-track-bookmarks', '*');
        repo.gitPush('feature');
        const pushedCommit = repo.getCommitId('feature');
        for (let index = 0; index < unpushedCommits; index++) {
            repo.new([], 'unpushed');
            repo.bookmarkMove('feature', '@');
        }
        const repository = await openRepository();
        expect(repository.state.HEAD).toMatchObject({
            name: 'feature',
            upstream: { remote: 'origin', name: 'feature' },
            ahead: unpushedCommits,
            behind: 0,
        });
        await expect(repository.getBranch('refs/remotes/origin/feature')).resolves.toMatchObject({
            name: 'origin/feature',
            commit: pushedCommit,
        });
        remote.dispose();
    });

    test('remotes and configuration are those of the backing Git repository', async () => {
        repo.addRemote('origin', REMOTE_URL);
        const repository = await openRepository();
        expect(repository.state.remotes).toEqual([
            { name: 'origin', fetchUrl: REMOTE_URL, pushUrl: REMOTE_URL, isReadOnly: false },
        ]);
        await expect(repository.getConfig('remote.origin.url')).resolves.toBe(REMOTE_URL);
        await repository.setConfig('branch.feature.github-pr-owner-number', 'owner#project#1');
        await expect(repository.getConfigs()).resolves.toContainEqual({
            key: 'branch.feature.github-pr-owner-number',
            value: 'owner#project#1',
        });
        await expect(repository.getConfig('branch.missing.remote')).resolves.toBe('');
    });

    test.each([
        { form: 'relative', toPath: () => 'file.txt' },
        { form: 'absolute', toPath: () => path.join(repo.path, 'file.txt') },
    ])('files and diffs are readable by $form path', async ({ toPath }) => {
        const repository = await openRepository();
        const [main, feature] = [repo.getCommitId('main'), repo.getCommitId('feature')];
        await expect(repository.show(main, toPath())).resolves.toBe('one\ntwo\n');
        await expect(repository.getObjectDetails(main, toPath())).resolves.toMatchObject({ mode: '100644', size: 8 });
        for (const diff of [repository.diffBetween(main, feature, toPath()), repository.diffWith(main, toPath())]) {
            await expect(diff).resolves.toContain('-two\n+changed\n');
        }
    });

    test('diffs between commits start at their merge base', async () => {
        repo.new(['main'], 'sibling');
        repo.writeFile('sibling.txt', 'x\n');
        repo.bookmark('sibling', '@');
        const repository = await openRepository();
        const [sibling, feature] = [repo.getCommitId('sibling'), repo.getCommitId('feature')];
        await expect(repository.getMergeBase(sibling, feature)).resolves.toBe(repo.getCommitId('main'));
        const changes = await repository.diffBetween(sibling, feature);
        expect(changes.map(({ uri }) => path.basename(uri.fsPath))).toEqual(['file.txt']);
    });

    test('unsaved text can be compared with a committed file', async () => {
        const repository = await openRepository();
        const { object } = await repository.getObjectDetails(repo.getCommitId('main'), 'file.txt');
        const edited = await repository.hashObject('one\nedited\n');
        await expect(repository.diffBlobs(object, edited)).resolves.toContain('-two\n+edited\n');
    });

    test('commits are readable and missing objects are errors', async () => {
        const repository = await openRepository();
        await expect(repository.getCommit(repo.getCommitId('feature'))).resolves.toMatchObject({
            hash: repo.getCommitId('feature'),
            message: 'feature',
            parents: [repo.getCommitId('main')],
        });
        await expect(repository.getCommit('0'.repeat(39).concat('1'))).rejects.toThrow();
        await expect(repository.getObjectDetails(repo.getCommitId('main'), 'missing.txt')).rejects.toThrow(
            "File 'missing.txt' does not exist",
        );
        await expect(repository.getBranch('missing')).rejects.toThrow("Branch 'missing' does not exist");
    });

    test('a conflicted bookmark is an error', async () => {
        const repository = await openRepository();
        repo.new(['main'], 'elsewhere');
        const operation = repo.getCurrentOperationId();
        repo.bookmarkMove('feature', 'main');
        runConcurrently(repo, operation, ['bookmark', 'set', 'feature', '-r', '@', '--allow-backwards']);
        repo.snapshot();
        await expect(repository.getBranch('feature')).rejects.toThrow("Bookmark 'feature' is conflicted");
    });

    test('operations without a jj equivalent fail and name themselves', async () => {
        const repository = await openRepository();
        expect(repository).toHaveProperty('checkout');
        const { checkout } = Object.assign({ checkout: async () => {} }, repository);
        await expect(checkout()).rejects.toThrow("'checkout'");
    });

    test('a repository that the Git extension opens is left to it', async () => {
        vi.mocked(vscode.extensions.getExtension).mockReturnValue(
            createMock<vscode.Extension<unknown>>({ id: 'vscode.git' }),
        );
        await repositoryManager.maybeRegisterRepositoryContainingUri(Uri.file(repo.path));
        await provider.openExisting();
        expect(provider.repositories).toHaveLength(colocate ? 0 : 1);
    });

    test('closing a repository withdraws it', async () => {
        const repository = await openRepository();
        const closed = vi.fn();
        provider.onDidCloseRepository(closed);
        await repositoryManager.closeRepository(Uri.file(repo.path));
        expect(closed).toHaveBeenCalledWith(repository);
        expect(provider.repositories).toEqual([]);
    });
});
