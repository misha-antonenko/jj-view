/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createVscodeMock } from './vscode-mock';

vi.mock('vscode', () => createVscodeMock());

import type { GitRepository } from '../vscode/github-pull-requests/git-provider-types';
import { GitProviderFixture } from './git-provider-fixture';
import type { TestRepo } from './test-repo';

describe.each([{ colocate: true }, { colocate: false }])('Git remotes of jj (colocate: $colocate)', ({ colocate }) => {
    let fixture: GitProviderFixture;
    let repo: TestRepo;
    let repository: GitRepository;

    beforeEach(async () => {
        fixture = new GitProviderFixture({ colocate });
        repo = fixture.repo;
        repository = await fixture.open();
    });

    afterEach(() => fixture.dispose());

    test('the background check of the current branch does not fetch', async () => {
        fixture.pushFromElsewhere('feature', { parent: 'feature', message: 'update' });
        const operation = repo.getCurrentOperationId();
        const stateChanged = vi.fn();
        repository.state.onDidChange(stateChanged);
        await repository.fetch('origin', 'feature');
        expect(stateChanged).not.toHaveBeenCalled();
        expect(repo.getCurrentOperationId()).toBe(operation);
    });

    test.each([
        { form: 'full name', fetch: () => repository.fetch('origin', 'refs/heads/feature') },
        { form: 'options', fetch: () => repository.fetch({ remote: 'origin', ref: 'feature' }) },
        { form: 'refspec', fetch: () => repository.fetch('origin', '+refs/heads/feature:refs/remotes/origin/feature') },
        { form: 'prune', fetch: () => repository.fetch({ prune: true }) },
        { form: 'pull', fetch: () => repository.pull() },
    ])('changes above HEAD follow the fetched branch ($form)', async ({ fetch }) => {
        repo.describe('mine');
        repo.writeFile('mine.txt', 'mine\n');
        repo.new([], 'also mine');
        const updated = fixture.pushFromElsewhere('feature', { parent: 'feature', message: 'update' });
        await fetch();
        expect(repository.state.HEAD).toMatchObject({ name: 'feature', commit: updated, ahead: 0, behind: 0 });
        expect(repo.getLog('feature..@', 'description')).toBe('also mine\nmine');
        expect(repo.readFile('mine.txt')).toBe('mine\n');
    });

    test('changes follow a branch that was rewritten on the remote', async () => {
        repo.writeFile('mine.txt', 'mine\n');
        const rewritten = fixture.pushFromElsewhere('feature', { parent: 'main', message: 'rewritten' });
        await repository.pull();
        expect(repository.state.HEAD).toMatchObject({ name: 'feature', commit: rewritten });
        expect(repo.getParents('@')).toEqual([repo.getChangeId('feature')]);
        expect(repo.readFile('mine.txt')).toBe('mine\n');
    });

    test('a pull moves a working copy that edits the branch itself', async () => {
        repo.edit('feature');
        const updated = fixture.pushFromElsewhere('feature', { parent: 'feature', message: 'update' });
        await repository.pull();
        expect(repository.state.HEAD).toMatchObject({ name: 'feature', commit: updated });
    });

    test('a merge with other changes is not rebased', async () => {
        repo.new(['main'], 'other');
        repo.new(['feature', '@'], 'merge');
        await repository.status();
        const parents = repo.getParents('@');
        fixture.pushFromElsewhere('feature', { parent: 'feature', message: 'update' });
        await expect(repository.pull()).rejects.toThrow('jj rebase');
        expect(repo.getParents('@')).toEqual(parents);
    });

    test('fetching another branch leaves the working copy where it is', async () => {
        const updated = fixture.pushFromElsewhere('main', { parent: 'main', message: 'update' });
        const current = repo.getCommitId('@');
        await repository.fetch('origin', 'main');
        expect(repo.getCommitId('main')).toBe(updated);
        expect(repo.getCommitId('@')).toBe(current);
    });

    test('a branch can be fetched into a bookmark with another name and pulled later', async () => {
        const first = fixture.pushFromElsewhere('patch', { parent: 'main', message: 'first' });
        await repository.fetch('origin', 'patch:pr/someone/1');
        expect(repo.getCommitId('bookmarks(exact:"pr/someone/1")')).toBe(first);
        await repository.checkout('pr/someone/1');
        await repository.setBranchUpstream('pr/someone/1', 'refs/remotes/origin/patch');
        const rewritten = fixture.pushFromElsewhere('patch', { parent: 'main', message: 'second' });
        await repository.pull();
        expect(repository.state.HEAD).toMatchObject({ name: 'pr/someone/1', commit: rewritten, behind: 0 });
        expect(repo.getParents('@')).toEqual([repo.getChangeId(rewritten)]);
    });

    test('a pull keeps a bookmark that diverged under another name', async () => {
        fixture.pushFromElsewhere('patch', { parent: 'main', message: 'first' });
        await repository.fetch('origin', 'patch:pr/someone/1');
        await repository.checkout('pr/someone/1');
        await repository.setBranchUpstream('pr/someone/1', 'refs/remotes/origin/patch');
        repo.describe('mine');
        repo.bookmarkMove('"pr/someone/1"', '@');
        await repository.status();
        const mine = repo.getCommitId('@');
        fixture.pushFromElsewhere('patch', { parent: 'main', message: 'second' });
        await expect(repository.pull()).rejects.toThrow('diverged');
        expect(repo.getCommitId('bookmarks(exact:"pr/someone/1")')).toBe(mine);
    });

    test('a branch that is missing on the remote is an error', async () => {
        await expect(repository.fetch('origin', 'missing')).rejects.toMatchObject({
            stderr: expect.stringMatching(/^fatal: couldn't find remote ref missing/),
        });
        await expect(repository.push('origin', 'missing')).rejects.toThrow("No such branch: 'missing'");
    });

    test('fetch rejects a destination that is not a branch', async () => {
        await expect(repository.fetch('origin', 'main:refs/notes/main')).rejects.toThrow('refs/notes/main');
    });

    test.each([
        { form: 'the current branch', push: () => repository.push() },
        { form: 'a named branch', push: () => repository.push('origin', 'feature', true) },
        { form: 'a refspec', push: () => repository.push('origin', 'HEAD:refs/heads/feature') },
    ])('push updates $form', async ({ push }) => {
        repo.describe('more');
        repo.bookmarkMove('feature', '@');
        repo.new();
        await repository.status();
        expect(repository.state.HEAD).toMatchObject({ name: 'feature', ahead: 1 });
        await push();
        expect(fixture.getPushedCommit('feature')).toBe(repo.getCommitId('feature'));
        expect(repository.state.HEAD).toMatchObject({ name: 'feature', ahead: 0 });
    });

    test('a new branch gets its upstream from the push', async () => {
        repo.describe('topic');
        repo.bookmark('topic', '@');
        repo.new();
        await repository.status();
        await expect(repository.push()).rejects.toThrow("'topic' has no upstream");
        await repository.push('origin', 'topic', true);
        expect(fixture.getPushedCommit('topic')).toBe(repo.getCommitId('topic'));
        expect(repository.state.HEAD?.upstream).toEqual({ remote: 'origin', name: 'topic' });
        await expect(repository.getConfig('branch.topic.merge')).resolves.toBe('refs/heads/topic');
    });

    test('push to another name is an error', async () => {
        await expect(repository.push('origin', 'feature:other')).rejects.toThrow("'feature' as 'other'");
    });

    test('a branch deleted on the remote does not take the current change with it', async () => {
        repo.writeFile('mine.txt', 'mine\n');
        fixture.deleteFromElsewhere('feature');
        await repository.fetch({ prune: true });
        await expect(repository.getBranch('feature')).rejects.toThrow('No such branch');
        expect(repo.readFile('mine.txt')).toBe('mine\n');
    });
});
