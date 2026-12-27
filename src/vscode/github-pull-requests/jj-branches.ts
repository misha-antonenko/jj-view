/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { GitConfiguration } from '../../core/git-configuration';
import type { GitObjectStore } from '../../core/git-object-store';
import { matchExactly } from '../../core/jj-patterns';
import type { JjLogEntry } from '../../core/jj-schemas';
import type { JjService } from '../../core/jj-service';
import { type GitBranch, GitRefType, type GitUpstream } from './git-provider-types';

const NEAREST_BOOKMARKED_REVSET = 'heads(::@ & bookmarks())';
const PREFERRED_REMOTE = 'origin';
const COMMIT_HASH = /^[0-9a-f]{40}$/;

/** Has the text and the `stderr` by which callers of Git recognize a missing branch. */
export class NoSuchBranchError extends Error {
    readonly stderr: string;

    constructor(name: string) {
        super(`No such branch: '${name}'`);
        this.name = 'NoSuchBranchError';
        this.stderr = `error: branch '${name}' not found`;
    }
}

/** Presents the bookmarks of a jj repository as Git branches. */
export class JjBranches {
    private checkedOutName: string | undefined;

    constructor(
        private readonly jj: JjService,
        private readonly store: GitObjectStore,
        private readonly configuration: GitConfiguration,
    ) {}

    /**
     * The branch that Git would have checked out: the bookmark on the nearest bookmarked ancestor of `@`, `@` included.
     *
     * If that commit has several bookmarks, the one passed to `preferAsHead` is chosen, then a pushed one, then the
     * first by name.
     * Resolves to a branch without a name at `@-` if there is no such ancestor or if several unrelated ones are nearest.
     */
    async getHead(): Promise<GitBranch> {
        const nearest = await this.jj.getLog({ revision: NEAREST_BOOKMARKED_REVSET, omitChanges: true });
        const names = nearest.length === 1 ? getLocalBookmarkNames(nearest[0]) : [];
        if (names.length === 0) {
            const [parent] = await this.jj.getLog({ revision: '@-', omitChanges: true });
            return { type: GitRefType.Head, commit: parent.commit_id };
        }
        const branches = await Promise.all(names.map((name) => this.describeLocal(name, nearest[0].commit_id)));
        return (
            branches.find((branch) => branch.name === this.checkedOutName) ??
            branches.find((branch) => branch.upstream !== undefined) ??
            branches[0]
        );
    }

    preferAsHead(name: string): void {
        this.checkedOutName = name;
    }

    /**
     * `name` is a local bookmark, `<remote>/<bookmark>`, or either in its full `refs/` form.
     * Rejects with `NoSuchBranchError` if there is no such branch, and if the bookmark is conflicted.
     */
    async getBranch(name: string): Promise<GitBranch> {
        const localCommit = await this.findLocal(name);
        if (localCommit !== undefined) {
            return this.describeLocal(toLocalName(name), localCommit);
        }
        const upstream = parseRemoteBranch(name);
        const commit = await this.findRemote(upstream);
        if (commit === undefined) {
            throw new NoSuchBranchError(name);
        }
        return {
            type: GitRefType.RemoteHead,
            name: `${upstream.remote}/${upstream.name}`,
            commit,
            remote: upstream.remote,
        };
    }

    /** Resolves to the commit of a local bookmark, given by name or as `refs/heads/<name>`, if it exists. */
    async findLocal(name: string): Promise<string | undefined> {
        if (name.startsWith('refs/remotes/')) {
            return undefined;
        }
        const localName = toLocalName(name);
        return this.findTarget(localName, `bookmarks(${matchExactly(localName)})`);
    }

    /** Resolves to the commit of a remote bookmark as of the last fetch, if it exists. */
    findRemote({ remote, name }: GitUpstream): Promise<string | undefined> {
        return this.findTarget(`${name}@${remote}`, `remote_bookmarks(${matchExactly(name)}, ${matchExactly(remote)})`);
    }

    /** Resolves to the commit of the remote bookmark `name` as of the last fetch, preferring the remote `origin`. */
    async getPushedCommit(name: string): Promise<string | undefined> {
        return (await this.findUpstream(name))?.commit;
    }

    /** Replaces `HEAD` and branch names by their commits. Any other revision is returned unchanged. */
    async resolveRevision(revision: string): Promise<string> {
        if (COMMIT_HASH.test(revision)) {
            return revision;
        }
        const branchCommit =
            revision === 'HEAD'
                ? (await this.getHead()).commit
                : ((await this.findLocal(revision)) ?? (await this.findRemote(parseRemoteBranch(revision))));
        return branchCommit ?? revision;
    }

    /** Applies `resolveRevision` to both ends of `A..B` or `A...B`; an empty end is `HEAD`. */
    async resolveRange(range: string): Promise<string> {
        const [from, separator, to] = range.split(/(\.{2,3})/);
        if (separator === undefined) {
            return this.resolveRevision(range);
        }
        const ends = await Promise.all([from, to].map((end) => this.resolveRevision(end || 'HEAD')));
        return ends.join(separator);
    }

    private async findTarget(bookmark: string, revset: string): Promise<string | undefined> {
        const targets = await this.jj.getLog({ revision: revset, omitChanges: true });
        if (targets.length > 1) {
            throw new Error(
                `Bookmark '${bookmark}' is conflicted: it points to ${targets.length} commits. Choose one with 'jj bookmark set'`,
            );
        }
        return targets[0]?.commit_id;
    }

    private async describeLocal(name: string, commit: string): Promise<GitBranch> {
        const pushed = await this.findUpstream(name);
        return {
            type: GitRefType.Head,
            name,
            commit,
            ...(pushed && {
                upstream: pushed.upstream,
                ...(await this.store.countDivergence(commit, pushed.commit)),
            }),
        };
    }

    /**
     * A pushed bookmark of the same name comes first, as jj pushes there. The configured remote wins over `origin`.
     * `jj bookmark list` omits remote bookmarks that are in sync, so every remote is queried.
     */
    private async findUpstream(name: string): Promise<{ upstream: GitUpstream; commit: string } | undefined> {
        const [configured, remotes] = await Promise.all([this.readConfiguredUpstream(name), this.jj.getGitRemotes()]);
        const names = remotes.map((remote) => remote.name).sort();
        const preferred = [configured?.remote, PREFERRED_REMOTE].filter((remote) => names.some((n) => n === remote));
        const candidates: GitUpstream[] = [...new Set([...preferred, ...names])].flatMap((remote) =>
            remote === undefined ? [] : [{ remote, name }],
        );
        if (configured && names.includes(configured.remote)) {
            candidates.push(configured);
        }
        const commits = await Promise.all(candidates.map((candidate) => this.findRemote(candidate)));
        const index = commits.findIndex((commit) => commit !== undefined);
        const commit = commits[index];
        return commit === undefined ? undefined : { upstream: candidates[index], commit };
    }

    private async readConfiguredUpstream(name: string): Promise<GitUpstream | undefined> {
        const [remote, merge] = await Promise.all([
            this.configuration.read(`branch.${name}.remote`),
            this.configuration.read(`branch.${name}.merge`),
        ]);
        return remote && merge ? { remote, name: toLocalName(merge) } : undefined;
    }
}

/** `name` is `<remote>/<bookmark>`, optionally with the prefix `refs/remotes/`. */
export function parseRemoteBranch(name: string): GitUpstream {
    const [remote, ...path] = name.replace(/^refs\/remotes\//, '').split('/');
    return { remote, name: path.join('/') };
}

export function toLocalName(name: string): string {
    return name.replace(/^refs\/heads\//, '');
}

function getLocalBookmarkNames(entry: JjLogEntry): string[] {
    return (entry.bookmarks ?? [])
        .filter((bookmark) => !bookmark.remote)
        .map((bookmark) => bookmark.name)
        .sort();
}
