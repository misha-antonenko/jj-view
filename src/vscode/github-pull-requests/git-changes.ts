/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as vscode from 'vscode';
import type { GitStoreFileChange } from '../../core/git-object-store';
import { type GitChange, GitChangeStatus } from './git-provider-types';

const CHANGE_STATUSES: Record<string, GitChangeStatus> = {
    A: GitChangeStatus.IndexAdded,
    C: GitChangeStatus.IndexCopied,
    D: GitChangeStatus.Deleted,
    M: GitChangeStatus.Modified,
    R: GitChangeStatus.IndexRenamed,
    T: GitChangeStatus.TypeChanged,
};

/** `rootUri` is the root of the repository that contains the changed file. */
export function toGitChange(rootUri: vscode.Uri, { status, path, renamedPath }: GitStoreFileChange): GitChange {
    const gitStatus = CHANGE_STATUSES[status];
    if (gitStatus === undefined) {
        throw new Error(`Git reported an unknown status '${status}' for '${path}'`);
    }
    const originalUri = vscode.Uri.joinPath(rootUri, path);
    const renameUri = renamedPath === undefined ? undefined : vscode.Uri.joinPath(rootUri, renamedPath);
    return { status: gitStatus, originalUri, renameUri, uri: renameUri ?? originalUri };
}
