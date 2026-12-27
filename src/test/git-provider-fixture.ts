/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as path from 'node:path';
import { expect, vi } from 'vitest';
import { CodeForgeRegistry } from '../core/code-forge-registry';
import { JjRepositoryManager } from '../core/jj-repository-manager';
import { Uri } from '../core/uri-utils';
import type { GitRepository } from '../vscode/github-pull-requests/git-provider-types';
import { JjGitProvider } from '../vscode/github-pull-requests/jj-git-provider';
import { FakeHostEnvironment } from './fake-host-environment';
import { TestRepo } from './test-repo';
import { accessPrivate, createMockLogOutputChannel } from './test-utils';

/**
 * A jj repository with the bookmarks `main` and `feature` (a child of `main`, checked out with `jj new`), both pushed
 * to the remote `origin`, and the Git repository that is provided for it.
 */
export class GitProviderFixture {
    readonly repo = new TestRepo();
    readonly origin = new TestRepo();
    private readonly manager: JjRepositoryManager;
    private readonly provider: JjGitProvider;

    constructor({ colocate }: { colocate: boolean }) {
        this.origin.init({ colocate: false });
        this.repo.init({ colocate });
        this.repo.addRemote('origin', path.join(this.origin.path, '.jj', 'repo', 'store', 'git'));
        this.repo.describe('base');
        this.repo.writeFile('file.txt', 'one\n');
        this.repo.bookmark('main', '@');
        this.repo.new([], 'feature');
        this.repo.writeFile('file.txt', 'one\ntwo\n');
        this.repo.bookmark('feature', '@');
        this.repo.gitPush('main');
        this.repo.gitPush('feature');
        this.repo.new(['feature']);

        const host = new FakeHostEnvironment();
        host.workspace.addFolder(Uri.file(this.repo.path));
        const logger = createMockLogOutputChannel();
        this.manager = new JjRepositoryManager(new CodeForgeRegistry(), logger, host);
        this.provider = new JjGitProvider(this.manager, logger);
    }

    /** Replaces the commit of `bookmark` in `origin` by a new commit on `parent`, as another user would. */
    pushFromElsewhere(bookmark: string, { parent, message }: { parent: string; message: string }): string {
        this.origin.gitImport();
        this.origin.new([parent], message);
        this.origin.writeFile('elsewhere.txt', `${message}\n`);
        this.origin.snapshot();
        const commit = this.origin.getCommitId('@');
        this.runInOrigin(['bookmark', 'set', '--allow-backwards', '-r', commit, bookmark]);
        return commit;
    }

    deleteFromElsewhere(bookmark: string): void {
        this.origin.gitImport();
        this.runInOrigin(['bookmark', 'delete', bookmark]);
    }

    /** The commit of `bookmark` in `origin`. */
    getPushedCommit(bookmark: string): string {
        this.origin.gitImport();
        return this.origin.getCommitId(bookmark);
    }

    private runInOrigin(command: string[]): void {
        const exec = accessPrivate<(args: string[]) => unknown>(this.origin, 'exec');
        exec.call(this.origin, command);
        exec.call(this.origin, ['git', 'export']);
    }

    async open(): Promise<GitRepository> {
        await this.manager.maybeRegisterRepositoryContainingUri(Uri.file(this.repo.path));
        await this.provider.openExisting();
        await vi.waitFor(() => expect(this.provider.repositories).toHaveLength(1));
        return this.provider.repositories[0];
    }

    onDidRefresh(listener: () => void): void {
        this.manager.repositories[0].onDidStatusChange(listener);
    }

    async dispose(): Promise<void> {
        this.provider.dispose();
        await this.manager.dispose();
        this.repo.dispose();
        this.origin.dispose();
    }
}
