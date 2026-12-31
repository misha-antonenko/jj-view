/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as vscode from 'vscode';
import type { HostCommands } from '../../core/host/host-environment';
import { JjContextKey } from '../../core/jj-context-keys';
import type { JjRepositoryManager } from '../../core/jj-repository-manager';
import type { JjLogEntry } from '../../core/jj-types';
import { getRevisionFromUri, isParentSideUri, type Uri } from '../../core/uri-utils';
import { toError } from '../../utils/error-utils';
import { canAbsorbCommit, canSquashCommit, isMutableCommit } from '../../utils/jj-utils';
import type { LoggerChannel } from '../../utils/output-channel';

/**
 * Keeps the `Editor*` keys of `JjContextKey` in line with the revision that the active
 * editor shows. A file on disk shows `@`.
 *
 * Every key is false on the parent side of a diff, and if the revision is unknown. The keys keep their values while no
 * editor is active.
 */
export class VsCodeEditorRevisionContext implements vscode.Disposable {
    private readonly _activeEditorSubscription: vscode.Disposable;
    private _latestUpdate = 0;

    constructor(
        private readonly _repositoryManager: JjRepositoryManager,
        private readonly _commands: HostCommands,
        private readonly _logger: LoggerChannel,
    ) {
        this._activeEditorSubscription = vscode.window.onDidChangeActiveTextEditor(() => this.update());
    }

    /**
     * Updates the keys. Callers must call this when the state of any repository changes.
     */
    async update(): Promise<void> {
        const update = ++this._latestUpdate;
        const uri = vscode.window.activeTextEditor?.document.uri;
        if (!uri) {
            return;
        }
        const revision = await this._getRevision(uri);
        if (update !== this._latestUpdate) {
            return;
        }
        await Promise.all([
            this._commands.setContextKey(
                JjContextKey.EditorRevisionMutable,
                revision !== undefined && isMutableCommit(revision),
            ),
            this._commands.setContextKey(
                JjContextKey.EditorParentMutable,
                revision !== undefined && canSquashCommit(revision),
            ),
            this._commands.setContextKey(
                JjContextKey.EditorAllowAbsorb,
                revision !== undefined && canAbsorbCommit(revision),
            ),
        ]);
    }

    dispose(): void {
        this._latestUpdate++;
        this._activeEditorSubscription.dispose();
    }

    private async _getRevision(uri: Uri): Promise<JjLogEntry | undefined> {
        const revision = uri.scheme === 'file' ? '@' : getRevisionFromUri(uri);
        const repository = this._repositoryManager.getRepositoryForUri(uri);
        if (!revision || !repository || isParentSideUri(uri)) {
            return undefined;
        }
        try {
            const [entry] = await repository.jj.getLog({ revision, limit: 1, omitChanges: true });
            return entry;
        } catch (error: unknown) {
            this._logger.debug(`[EditorRevision] Cannot look up ${revision}: ${toError(error).message}`);
            return undefined;
        }
    }
}
