/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as vscode from 'vscode';
import type { GitConfiguration, GitConfigurationEntry } from '../../core/git-configuration';
import type { GitObjectStore } from '../../core/git-object-store';
import type { JjRepository } from '../../core/jj-repository';
import { detectMimetype } from '../../core/mimetype';
import { CoalescingQueue } from '../../utils/coalescing-queue';
import { toError } from '../../utils/error-utils';
import type { LoggerChannel } from '../../utils/output-channel';
import { toGitChange } from './git-changes';
import type {
    GitBranch,
    GitBranchQuery,
    GitChange,
    GitCommit,
    GitLogOptions,
    GitObjectDetails,
    GitRefQuery,
    GitRemote,
    GitRepositoryReads,
    GitRepositoryState,
} from './git-provider-types';
import type { JjBranches } from './jj-branches';
import { listBranches } from './list-branches';

const DEFAULT_LOG_LENGTH = 32;

/** The parts of a jj repository's backing Git repository, all of the same repository. */
export interface GitBackend {
    readonly store: GitObjectStore;
    readonly configuration: GitConfiguration;
    readonly branches: JjBranches;
}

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

    private readonly stateChanged = new vscode.EventEmitter<void>();
    private readonly selectionChanged = new vscode.EventEmitter<void>();
    private readonly refreshes = new CoalescingQueue(() => this.loadState());
    private readonly subscription: vscode.Disposable;
    private workingCopyCommit = '';
    private currentState: GitRepositoryState;

    constructor(
        private readonly repository: JjRepository,
        private readonly backend: GitBackend,
        logger: LoggerChannel,
    ) {
        this.rootUri = vscode.Uri.file(repository.rootUri.fsPath);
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

    getConfigs(): Promise<GitConfigurationEntry[]> {
        return this.backend.configuration.list();
    }

    /** Resolves to an empty string if `key` is not set. */
    async getConfig(key: string): Promise<string> {
        return (await this.backend.configuration.read(key)) ?? '';
    }

    getGlobalConfig(key: string): Promise<string> {
        return this.getConfig(key);
    }

    async setConfig(key: string, value: string): Promise<string> {
        await this.backend.configuration.write(key, value);
        return value;
    }

    async getObjectDetails(treeish: string, path: string): Promise<GitObjectDetails> {
        return this.backend.store.describeFile(await this.backend.branches.resolveRevision(treeish), path);
    }

    async show(ref: string, path: string): Promise<string> {
        return this.backend.store.readFile(await this.backend.branches.resolveRevision(ref), path);
    }

    async buffer(ref: string, path: string): Promise<Buffer> {
        const { object } = await this.getObjectDetails(ref, path);
        return Buffer.from(await this.backend.store.readBlob(object));
    }

    async detectObjectType(object: string): Promise<{ mimetype: string }> {
        return { mimetype: detectMimetype(await this.backend.store.readBlob(object)) };
    }

    async getCommit(ref: string): Promise<GitCommit> {
        return this.backend.store.readCommit(await this.backend.branches.resolveRevision(ref));
    }

    async log({ range = 'HEAD', maxEntries = DEFAULT_LOG_LENGTH, path }: GitLogOptions = {}): Promise<GitCommit[]> {
        return this.backend.store.listCommits(await this.backend.branches.resolveRange(range), maxEntries, path);
    }

    async getMergeBase(ref1: string, ref2: string): Promise<string | undefined> {
        const { branches, store } = this.backend;
        const [commit1, commit2] = await Promise.all([ref1, ref2].map((ref) => branches.resolveRevision(ref)));
        return store.findMergeBase(commit1, commit2);
    }

    getBranch(name: string): Promise<GitBranch> {
        return this.backend.branches.getBranch(name);
    }

    getBranches(query: GitBranchQuery): Promise<GitBranch[]> {
        return listBranches(this.repository.jj, query);
    }

    getRefs(query: GitRefQuery): Promise<GitBranch[]> {
        return listBranches(this.repository.jj, query);
    }

    hashObject(data: string): Promise<string> {
        return this.backend.store.writeBlob(data);
    }

    diffBlobs(object1: string, object2: string): Promise<string> {
        return this.backend.store.diff([object1, object2]);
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
    async diffWith(ref: string, path?: string): Promise<GitChange[] | string> {
        return this.diffRange([await this.backend.branches.resolveRevision(ref), this.workingCopyCommit], path);
    }

    diffBetween(ref1: string, ref2: string): Promise<GitChange[]>;
    diffBetween(ref1: string, ref2: string, path: string): Promise<string>;
    async diffBetween(ref1: string, ref2: string, path?: string): Promise<GitChange[] | string> {
        return this.diffRange([await this.backend.branches.resolveRange(`${ref1}...${ref2}`)], path);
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
            this.backend.branches.getHead(),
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
        return path === undefined ? this.listChanges(range) : this.backend.store.diff(range, path);
    }

    private async listChanges(range: readonly string[]): Promise<GitChange[]> {
        return (await this.backend.store.listChanges(range)).map((change) => toGitChange(this.rootUri, change));
    }
}
