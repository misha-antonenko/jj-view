/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { JjService } from '../core/jj-service';
import { t } from '../core/l10n';
import { getJjViewConfig, getWorkspaceConfig, updateJjViewConfig } from './config-utils';

let hasRun = false;

/** Resets the run state for tests. */
export function resetGitColocationCheckForTesting(): void {
    hasRun = false;
}

/** Whether the Git directory of the repository is `.git` in the workspace root, where the Git extension finds it. */
export async function isGitColocated(jj: JjService): Promise<boolean> {
    const gitRoot = await jj.getGitRoot();
    if (!gitRoot) {
        return false;
    }
    return path.normalize(gitRoot) === path.normalize(path.join(await jj.getRepoRoot(), '.git'));
}

/** Whether the built-in Git extension provides the Git repositories in this window. */
export function isGitExtensionActive(): boolean {
    return getWorkspaceConfig<boolean>('git', 'enabled') !== false && !!vscode.extensions.getExtension('vscode.git');
}

/** Checks if the repository is git-colocated and prompts the user to disable the Git extension if necessary. */
export async function checkGitColocation(jj: JjService): Promise<void> {
    if (!(await jj.getGitRoot())) {
        return; // Not git-backed
    }

    if (hasRun) {
        return;
    }
    hasRun = true;

    if (!(await isGitColocated(jj))) {
        return;
    }

    if (!isGitExtensionActive()) {
        return;
    }

    const isSuppressed = getJjViewConfig<boolean>('suppressGitColocationWarning') === true;

    if (isSuppressed) {
        return;
    }

    const disableAction = t('Disable Git Extension');
    const ignoreAction = t("Don't Show Again");
    const result = await vscode.window.showInformationMessage(
        t(
            'Colocated Jujutsu and Git repository detected. We recommend disabling the built-in Git extension to avoid conflicting source control views.',
        ),
        disableAction,
        ignoreAction,
    );

    if (result === disableAction) {
        await vscode.commands.executeCommand('workbench.action.openSettings', 'git.enabled');
    } else if (result === ignoreAction) {
        await updateJjViewConfig('suppressGitColocationWarning', true, vscode.ConfigurationTarget.Global);
    }
}
