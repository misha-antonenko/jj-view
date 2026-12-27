/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { GitObjectStore } from '../../core/git-object-store';
import type { JjLogEntry } from '../../core/jj-schemas';
import type { JjService } from '../../core/jj-service';
import { type GitBranch, GitRefType, type GitUpstream } from './git-provider-types';

const NEAREST_BOOKMARKED_REVSET = 'heads(::@ & bookmarks())';
const PREFERRED_REMOTE = 'origin';

/** Presents the bookmarks of a jj repository as Git branches. */
export class JjBranches {
    constructor(
        private readonly jj: JjService,
        private readonly store: GitObjectStore,
    ) {}

    /**
     * The branch that Git would have checked out: the bookmark on the nearest bookmarked ancestor of `@`, `@` included.
     *
     * If that commit has several bookmarks, a pushed one is preferred, then the first by name.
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
        return branches.find((branch) => branch.upstream !== undefined) ?? branches[0];
    }

    /**
     * `name` is a local bookmark, `<remote>/<bookmark>`, or either in its full `refs/` form.
     * Rejects if there is no such branch or if the bookmark is conflicted.
     */
    async getBranch(name: string): Promise<GitBranch> {
        const localName = name.replace(/^refs\/heads\//, '');
        const localCommit = name.startsWith('refs/remotes/')
            ? undefined
            : await this.findTarget(localName, `bookmarks(${exactly(localName)})`);
        if (localCommit !== undefined) {
            return this.describeLocal(localName, localCommit);
        }
        const remoteName = name.replace(/^refs\/remotes\//, '');
        const [remote, ...path] = remoteName.split('/');
        const commit = await this.findRemoteTarget({ remote, name: path.join('/') });
        if (commit === undefined) {
            throw new Error(`Branch '${name}' does not exist`);
        }
        return { type: GitRefType.RemoteHead, name: remoteName, commit, remote };
    }

    private findRemoteTarget({ remote, name }: GitUpstream): Promise<string | undefined> {
        return this.findTarget(`${name}@${remote}`, `remote_bookmarks(${exactly(name)}, ${exactly(remote)})`);
    }

    private async findTarget(bookmark: string, revset: string): Promise<string | undefined> {
        const targets = await this.jj.getLog({ revision: revset, omitChanges: true });
        if (targets.length > 1) {
            throw new Error(`Bookmark '${bookmark}' is conflicted: it points to ${targets.length} commits`);
        }
        return targets[0]?.commit_id;
    }

    private async describeLocal(name: string, commit: string): Promise<GitBranch> {
        const upstream = await this.findUpstream(name);
        return {
            type: GitRefType.Head,
            name,
            commit,
            ...(upstream && {
                upstream: { remote: upstream.remote, name },
                ...(await this.store.countDivergence(commit, upstream.commit)),
            }),
        };
    }

    /** `jj bookmark list` omits remote bookmarks that are in sync, so every remote is queried. */
    private async findUpstream(name: string): Promise<{ remote: string; commit: string } | undefined> {
        const remotes = (await this.jj.getGitRemotes()).map((remote) => remote.name).sort();
        const candidates = await Promise.all(
            remotes.map(async (remote) => ({ remote, commit: await this.findRemoteTarget({ remote, name }) })),
        );
        const pushed = candidates.flatMap(({ remote, commit }) => (commit === undefined ? [] : [{ remote, commit }]));
        return pushed.find(({ remote }) => remote === PREFERRED_REMOTE) ?? pushed[0];
    }
}

function exactly(name: string): string {
    return `exact:${JSON.stringify(name)}`;
}

function getLocalBookmarkNames(entry: JjLogEntry): string[] {
    return (entry.bookmarks ?? [])
        .filter((bookmark) => !bookmark.remote)
        .map((bookmark) => bookmark.name)
        .sort();
}
