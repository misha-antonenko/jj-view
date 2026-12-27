/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as vscode from 'vscode';
import { GitObjectStore, type GitStoreFileChange } from '../../core/git-object-store';
import type { JjRepository } from '../../core/jj-repository';
import { CoalescingQueue } from '../../utils/coalescing-queue';
import { toError } from '../../utils/error-utils';
import type { LoggerChannel } from '../../utils/output-channel';
import {
    type GitBranch,
    type GitChange,
    GitChangeStatus,
    type GitCommit,
    type GitConfigEntry,
    type GitObjectDetails,
    type GitRemote,
    type GitRepositoryReads,
    type GitRepositoryState,
} from './git-provider-types';
import { JjBranches } from './jj-branches';

const CHANGE_STATUSES: Record<string, GitChangeStatus> = {
    A: GitChangeStatus.IndexAdded,
    C: GitChangeStatus.IndexCopied,
    D: GitChangeStatus.Deleted,
    M: GitChangeStatus.Modified,
    R: GitChangeStatus.IndexRenamed,
    T: GitChangeStatus.TypeChanged,
};

/**
 * A jj repository in the form of a Git repository.
 *
 * `HEAD` is defined by `JjBranches.getHead`. The working tree is the commit of `@`, so everything between the two counts
 * as uncommitted. Diffs between two references start at their merge base.
 * Users must call `refresh` before they read `state`; afterwards it follows the repository.
 */
export class JjGitRepository implements GitRepositoryReads, vscode.Disposable {
    readonly rootUri: vscode.Uri;
    readonly inputBox = { value: '' };
    readonly ui: GitRepositoryReads['ui'];

    private readonly store: GitObjectStore;
    private readonly branches: JjBranches;
    private readonly stateChanged = new vscode.EventEmitter<void>();
    private readonly selectionChanged = new vscode.EventEmitter<void>();
    private readonly refreshes = new CoalescingQueue(() => this.loadState());
    private readonly subscription: vscode.Disposable;
    private workingCopyCommit = '';
    private currentState: GitRepositoryState;

    constructor(
        private readonly repository: JjRepository,
        logger: LoggerChannel,
    ) {
        this.rootUri = vscode.Uri.file(repository.rootUri.fsPath);
        this.store = new GitObjectStore(repository.jj);
        this.branches = new JjBranches(repository.jj, this.store);
        this.ui = { selected: true, onDidChange: this.selectionChanged.event };
        this.currentState = this.createState(undefined, [], []);
        this.subscription = repository.onDidStatusChange(() => {
            this.refresh().catch((error: unknown) => {
                logger.error('[GitHub Pull Requests] Failed to read the repository state', toError(error));
            });
        });
    }

    get state(): GitRepositoryState {
        return this.currentState;
    }

    refresh(): Promise<void> {
        return this.refreshes.run();
    }

    async status(): Promise<void> {
        await this.refresh();
    }

    getConfigs(): Promise<GitConfigEntry[]> {
        return this.store.listConfig();
    }

    /** Resolves to an empty string if `key` is not set. */
    async getConfig(key: string): Promise<string> {
        const entries = await this.store.listConfig();
        const normalizedKey = normalizeConfigKey(key);
        return entries.findLast((entry) => entry.key === normalizedKey)?.value ?? '';
    }

    getGlobalConfig(key: string): Promise<string> {
        return this.getConfig(key);
    }

    async setConfig(key: string, value: string): Promise<string> {
        await this.store.setConfig(key, value);
        return value;
    }

    getObjectDetails(treeish: string, path: string): Promise<GitObjectDetails> {
        return this.store.describeFile(treeish, path);
    }

    show(ref: string, path: string): Promise<string> {
        return this.store.readFile(ref, path);
    }

    getCommit(ref: string): Promise<GitCommit> {
        return this.store.readCommit(ref);
    }

    getMergeBase(ref1: string, ref2: string): Promise<string | undefined> {
        return this.store.findMergeBase(ref1, ref2);
    }

    getBranch(name: string): Promise<GitBranch> {
        return this.branches.getBranch(name);
    }

    hashObject(data: string): Promise<string> {
        return this.store.writeBlob(data);
    }

    diffBlobs(object1: string, object2: string): Promise<string> {
        return this.store.diff([object1, object2]);
    }

    diffWithHEAD(): Promise<GitChange[]>;
    diffWithHEAD(path: string): Promise<string>;
    diffWithHEAD(path?: string): Promise<GitChange[] | string> {
        const head = this.state.HEAD?.commit;
        if (head === undefined) {
            throw new Error(`The state of repository ${this.rootUri.fsPath} is not loaded`);
        }
        return this.diffRange([head, this.workingCopyCommit], path);
    }

    diffWith(ref: string): Promise<GitChange[]>;
    diffWith(ref: string, path: string): Promise<string>;
    diffWith(ref: string, path?: string): Promise<GitChange[] | string> {
        return this.diffRange([ref, this.workingCopyCommit], path);
    }

    diffBetween(ref1: string, ref2: string): Promise<GitChange[]>;
    diffBetween(ref1: string, ref2: string, path: string): Promise<string>;
    diffBetween(ref1: string, ref2: string, path?: string): Promise<GitChange[] | string> {
        return this.diffRange([`${ref1}...${ref2}`], path);
    }

    dispose(): void {
        this.subscription.dispose();
        this.stateChanged.dispose();
        this.selectionChanged.dispose();
    }

    private async loadState(): Promise<void> {
        const { jj } = this.repository;
        const [[workingCopy], head, remotes] = await Promise.all([
            jj.getLog({ revision: '@', omitChanges: true }),
            this.branches.getHead(),
            jj.getGitRemotes(),
        ]);
        const changes = await this.listChanges([head.commit ?? workingCopy.commit_id, workingCopy.commit_id]);
        this.workingCopyCommit = workingCopy.commit_id;
        this.currentState = this.createState(
            head,
            remotes.map(({ name, url }) => ({ name, fetchUrl: url, pushUrl: url, isReadOnly: false })),
            changes,
        );
        this.stateChanged.fire();
    }

    private createState(
        head: GitBranch | undefined,
        remotes: GitRemote[],
        workingTreeChanges: GitChange[],
    ): GitRepositoryState {
        return {
            HEAD: head,
            remotes,
            workingTreeChanges,
            submodules: [],
            rebaseCommit: undefined,
            mergeChanges: [],
            indexChanges: [],
            onDidChange: this.stateChanged.event,
        };
    }

    private diffRange(range: readonly string[], path: string | undefined): Promise<GitChange[] | string> {
        return path === undefined ? this.listChanges(range) : this.store.diff(range, path);
    }

    private async listChanges(range: readonly string[]): Promise<GitChange[]> {
        return (await this.store.listChanges(range)).map((change) => this.toGitChange(change));
    }

    private toGitChange({ status, path, renamedPath }: GitStoreFileChange): GitChange {
        const gitStatus = CHANGE_STATUSES[status];
        if (gitStatus === undefined) {
            throw new Error(`Git reported an unknown status '${status}' for '${path}'`);
        }
        const originalUri = vscode.Uri.joinPath(this.rootUri, path);
        const renameUri = renamedPath === undefined ? undefined : vscode.Uri.joinPath(this.rootUri, renamedPath);
        return { status: gitStatus, originalUri, renameUri, uri: renameUri ?? originalUri };
    }
}

function normalizeConfigKey(key: string): string {
    const first = key.indexOf('.');
    const last = key.lastIndexOf('.');
    return key.slice(0, first).toLowerCase() + key.slice(first, last) + key.slice(last).toLowerCase();
}
