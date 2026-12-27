/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { matchExactly } from '../../core/jj-patterns';
import type { JjLogEntry } from '../../core/jj-schemas';
import type { JjService } from '../../core/jj-service';
import { type GitBranch, type GitBranchQuery, GitRefType } from './git-provider-types';

const LOCAL_PATTERN = 'refs/heads/';
const REMOTE_PATTERN = /^(?:refs\/)?remotes\/([^/]+)\/(.+)$/;

/** Omits conflicted bookmarks. Rejects a query that is neither for local branches nor for one remote branch. */
export async function listBranches(jj: JjService, query: GitBranchQuery): Promise<GitBranch[]> {
    const { contains, count, pattern = query.remote ? 'refs/remotes/' : LOCAL_PATTERN, sort } = query;
    const findBookmarked = (revset: string): Promise<JjLogEntry[]> =>
        jj.getLog({
            revision: contains === undefined ? revset : `(${revset}) & ${contains}::`,
            omitChanges: true,
        });

    if (pattern === LOCAL_PATTERN) {
        const entries = await findBookmarked('bookmarks()');
        return selectLocalBranches(entries, sort).slice(0, count);
    }
    const [, remote, name] = REMOTE_PATTERN.exec(pattern) ?? [];
    if (name === undefined) {
        throw new Error(
            `JJ View cannot list the references '${pattern}'. Use '${LOCAL_PATTERN}' or 'remotes/<remote>/<branch>'`,
        );
    }
    const targets = await findBookmarked(`remote_bookmarks(${matchExactly(name)}, ${matchExactly(remote)})`);
    return targets.length === 1
        ? [{ type: GitRefType.RemoteHead, name: `${remote}/${name}`, commit: targets[0].commit_id, remote }]
        : [];
}

function selectLocalBranches(entries: readonly JjLogEntry[], sort: GitBranchQuery['sort']): GitBranch[] {
    const branches = entries.flatMap((entry) =>
        entry.bookmarks
            .filter(({ remote }) => !remote)
            .map(({ name }) => ({ name, commit: entry.commit_id, date: Date.parse(entry.committer.timestamp) })),
    );
    return branches
        .filter(({ name }) => branches.filter((other) => other.name === name).length === 1)
        .sort((a, b) => (sort === 'committerdate' ? b.date - a.date : 0) || a.name.localeCompare(b.name))
        .map(({ name, commit }) => ({ type: GitRefType.Head, name, commit }));
}
