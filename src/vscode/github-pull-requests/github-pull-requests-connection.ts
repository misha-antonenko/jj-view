/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as vscode from 'vscode';
import type { JjRepositoryManager } from '../../core/jj-repository-manager';
import { toError } from '../../utils/error-utils';
import type { LoggerChannel } from '../../utils/output-channel';
import type { GitHubPullRequestsApi } from './git-provider-types';
import { JjGitProvider } from './jj-git-provider';

const EXTENSION_ID = 'GitHub.vscode-pull-request-github';

/**
 * Makes the GitHub Pull Requests extension work with the open jj repositories.
 *
 * Connects as soon as that extension is available, including when it is installed or enabled later.
 */
export class GitHubPullRequestsConnection implements vscode.Disposable {
    private readonly disposables: vscode.Disposable[] = [];
    private isConnecting = false;

    constructor(
        private readonly repositoryManager: JjRepositoryManager,
        private readonly logger: LoggerChannel,
    ) {
        this.disposables.push(vscode.extensions.onDidChange(() => this.connect()));
        void this.connect();
    }

    dispose(): void {
        for (const disposable of this.disposables.splice(0).reverse()) {
            disposable.dispose();
        }
    }

    private async connect(): Promise<void> {
        const extension = vscode.extensions.getExtension<GitHubPullRequestsApi>(EXTENSION_ID);
        if (!extension || this.isConnecting) {
            return;
        }
        this.isConnecting = true;
        try {
            const api = await extension.activate();
            const provider = new JjGitProvider(this.repositoryManager, this.logger);
            this.disposables.push(provider, api.registerGitProvider(provider));
            await provider.openExisting();
            this.logger.info('[GitHub Pull Requests] Connected');
        } catch (error: unknown) {
            this.logger.error('[GitHub Pull Requests] Failed to connect', toError(error));
        }
    }
}
