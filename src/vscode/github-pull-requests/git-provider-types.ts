/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Disposable, Event, Uri } from 'vscode';
import type { GitConfigurationEntry } from '../../core/git-configuration';

/** Numeric values are fixed by the API of VS Code's Git extension. */
export enum GitRefType {
    Head = 0,
    RemoteHead = 1,
    Tag = 2,
}

/** Numeric values are fixed by the API of VS Code's Git extension. */
export enum GitChangeStatus {
    IndexAdded = 1,
    IndexRenamed = 3,
    IndexCopied = 4,
    Modified = 5,
    Deleted = 6,
    TypeChanged = 11,
}

export interface GitUpstream {
    readonly remote: string;
    readonly name: string;
}

export interface GitBranch {
    readonly type: GitRefType;
    readonly name?: string;
    readonly commit?: string;
    readonly remote?: string;
    readonly upstream?: GitUpstream;
    readonly ahead?: number;
    readonly behind?: number;
}

export interface GitCommit {
    readonly hash: string;
    readonly message: string;
    readonly parents: string[];
    readonly authorDate?: Date;
    readonly authorName?: string;
    readonly authorEmail?: string;
    readonly commitDate?: Date;
}

export interface GitRemote {
    readonly name: string;
    readonly fetchUrl?: string;
    readonly pushUrl?: string;
    readonly isReadOnly: boolean;
}

export interface GitChange {
    readonly uri: Uri;
    readonly originalUri: Uri;
    readonly renameUri: Uri | undefined;
    readonly status: GitChangeStatus;
}

/** `path` defaults to all files, `range` to `HEAD` and its ancestors, `maxEntries` to 32. */
export interface GitLogOptions {
    readonly maxEntries?: number;
    readonly path?: string;
    readonly range?: string;
}

/**
 * `pattern` is `refs/heads/` for all local branches or `remotes/<remote>/<branch>` for one remote branch.
 * `contains` is a commit that the branches must include. `sort` defaults to `alphabetically`.
 */
export interface GitRefQuery {
    readonly contains?: string;
    readonly count?: number;
    readonly pattern?: string;
    readonly sort?: 'alphabetically' | 'committerdate';
}

/** `remote` needs a `pattern` that names one remote branch. */
export interface GitBranchQuery extends GitRefQuery {
    readonly remote?: boolean;
}

export interface GitObjectDetails {
    readonly mode: string;
    readonly object: string;
    readonly size: number;
}

export interface GitRepositoryState {
    readonly HEAD: GitBranch | undefined;
    readonly remotes: GitRemote[];
    readonly submodules: never[];
    readonly rebaseCommit: undefined;
    readonly mergeChanges: GitChange[];
    readonly indexChanges: GitChange[];
    readonly workingTreeChanges: GitChange[];
    readonly onDidChange: Event<void>;
}

/** The operations of a Git repository that do not modify its files, commits or branches. */
export interface GitRepositoryReads {
    readonly rootUri: Uri;
    readonly inputBox: { value: string };
    readonly state: GitRepositoryState;
    readonly ui: { readonly selected: boolean; readonly onDidChange: Event<void> };

    getConfigs(): Promise<GitConfigurationEntry[]>;
    getConfig(key: string): Promise<string>;
    getGlobalConfig(key: string): Promise<string>;
    setConfig(key: string, value: string): Promise<string>;
    getObjectDetails(treeish: string, path: string): Promise<GitObjectDetails>;
    show(ref: string, path: string): Promise<string>;
    buffer(ref: string, path: string): Promise<Buffer>;
    detectObjectType(object: string): Promise<{ mimetype: string }>;
    getCommit(ref: string): Promise<GitCommit>;
    log(options?: GitLogOptions): Promise<GitCommit[]>;
    getMergeBase(ref1: string, ref2: string): Promise<string | undefined>;
    getBranch(name: string): Promise<GitBranch>;
    getBranches(query: GitBranchQuery): Promise<GitBranch[]>;
    getRefs(query: GitRefQuery): Promise<GitBranch[]>;
    hashObject(data: string): Promise<string>;
    diffBlobs(object1: string, object2: string): Promise<string>;
    diffWithHEAD(): Promise<GitChange[]>;
    diffWithHEAD(path: string): Promise<string>;
    diffWith(ref: string): Promise<GitChange[]>;
    diffWith(ref: string, path: string): Promise<string>;
    diffBetween(ref1: string, ref2: string): Promise<GitChange[]>;
    diffBetween(ref1: string, ref2: string, path: string): Promise<string>;
    status(): Promise<void>;
}

export interface GitFetchOptions {
    readonly remote?: string;
    readonly ref?: string;
    readonly prune?: boolean;
}

/** The operations of a Git repository that modify it. `state` is current when they resolve. */
export interface GitRepositoryOperations {
    /** Starts a change on a branch or commit, or restores the file with the absolute path `target` from `HEAD`. */
    checkout(target: string): Promise<void>;
    /** Restores the files with these absolute paths from `HEAD`. */
    clean(paths: string[]): Promise<void>;
    /** Without `ref` the branch starts at the pushed bookmark of the same name, or else at `HEAD`. */
    createBranch(name: string, checkout: boolean, ref?: string): Promise<void>;
    /** Deletes only the local branch. Its commits stay visible. */
    deleteBranch(name: string, force?: boolean): Promise<void>;
    setBranchUpstream(name: string, upstream: string): Promise<void>;
    addRemote(name: string, url: string): Promise<void>;
    removeRemote(name: string): Promise<void>;
    /**
     * Fetches one branch, or every branch if there is no `ref`. Changes above `HEAD` follow its bookmark.
     *
     * Does nothing if `source` and `ref` are the remote and the short name of the upstream of `HEAD`: the GitHub Pull
     * Requests extension makes this call in the background, and `jj git fetch` changes the repository.
     */
    fetch(source?: string | GitFetchOptions, ref?: string): Promise<void>;
    /** Moves the current branch to its upstream. Rejects without changing the branch if the two have diverged. */
    pull(): Promise<void>;
    /** `ref` defaults to the current branch and `remote` to its upstream. */
    push(remote?: string, ref?: string, setUpstream?: boolean): Promise<void>;
}

export type GitRepository = GitRepositoryReads & GitRepositoryOperations;

/** The part of the Git provider contract that the GitHub Pull Requests extension requires. */
export interface GitProvider {
    readonly repositories: GitRepository[];
    readonly state: 'initialized';
    readonly onDidOpenRepository: Event<GitRepository>;
    readonly onDidCloseRepository: Event<GitRepository>;
}

export interface GitHubPullRequestsApi {
    registerGitProvider(provider: GitProvider): Disposable;
}
