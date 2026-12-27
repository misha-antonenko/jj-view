/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as vscode from 'vscode';
import type { JjRepository } from '../../core/jj-repository';
import type { JjRepositoryManager } from '../../core/jj-repository-manager';
import { toError } from '../../utils/error-utils';
import type { LoggerChannel } from '../../utils/output-channel';
import { isGitColocated, isGitExtensionActive } from '../git-colocation';
import type { GitProvider, GitRepositoryReads } from './git-provider-types';
import { JjGitRepository } from './jj-git-repository';
import { unsupportedGitOperations } from './unsupported-git-operations';

/**
 * Provides the open, Git-backed jj repositories as Git repositories.
 *
 * A repository is provided only once its state is loaded. A repository that the built-in Git extension opens itself is
 * left to that extension.
 */
export class JjGitProvider implements GitProvider, vscode.Disposable {
    readonly state = 'initialized';
    private readonly opened = new vscode.EventEmitter<GitRepositoryReads>();
    private readonly closed = new vscode.EventEmitter<GitRepositoryReads>();
    readonly onDidOpenRepository = this.opened.event;
    readonly onDidCloseRepository = this.closed.event;
    private readonly provided = new Map<JjRepository, JjGitRepository>();
    private readonly subscriptions: { dispose(): void }[];

    constructor(
        private readonly repositoryManager: JjRepositoryManager,
        private readonly logger: LoggerChannel,
    ) {
        this.subscriptions = [
            repositoryManager.onDidOpenRepository((repository) => this.open(repository)),
            repositoryManager.onDidCloseRepository((repository) => this.close(repository)),
        ];
    }

    get repositories(): GitRepositoryReads[] {
        return [...this.provided.values()];
    }

    async openExisting(): Promise<void> {
        await Promise.all(this.repositoryManager.repositories.map((repository) => this.open(repository)));
    }

    dispose(): void {
        for (const subscription of this.subscriptions) {
            subscription.dispose();
        }
        for (const repository of [...this.provided.keys()]) {
            this.close(repository);
        }
        this.opened.dispose();
        this.closed.dispose();
    }

    private async open(repository: JjRepository): Promise<void> {
        const { jj } = repository;
        try {
            if (!(await jj.getGitRoot())) {
                return;
            }
            if (isGitExtensionActive() && (await isGitColocated(jj))) {
                this.logger.info(
                    `[GitHub Pull Requests] ${jj.workspaceRoot} is provided by the built-in Git extension. Set "git.enabled" to false to use jj.`,
                );
                return;
            }
            const provided = Object.assign(new JjGitRepository(repository, this.logger), unsupportedGitOperations);
            await provided.refresh();
            if (this.provided.has(repository) || !this.repositoryManager.repositories.includes(repository)) {
                provided.dispose();
                return;
            }
            this.provided.set(repository, provided);
            this.opened.fire(provided);
        } catch (error: unknown) {
            this.logger.error(`[GitHub Pull Requests] Failed to provide ${jj.workspaceRoot}`, toError(error));
        }
    }

    private close(repository: JjRepository): void {
        const provided = this.provided.get(repository);
        if (!provided) {
            return;
        }
        this.provided.delete(repository);
        this.closed.fire(provided);
        provided.dispose();
    }
}
