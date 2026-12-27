/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { JjService } from '../../core/jj-service';
import type { BranchOperations } from './branch-operations';
import type { GitFetchOptions, GitUpstream } from './git-provider-types';
import { NoSuchBranchError, toLocalName } from './jj-branches';
import type { GitBackend } from './jj-git-repository';

/** Has the `stderr` by which callers of Git recognize a branch that was deleted on the remote. */
class NoSuchRemoteBranchError extends Error {
    readonly stderr: string;

    constructor({ remote, name }: GitUpstream) {
        super(`Remote '${remote}' has no branch '${name}'`);
        this.name = 'NoSuchRemoteBranchError';
        this.stderr = `fatal: couldn't find remote ref ${name}`;
    }
}

/** Implements the operations of `GitRepositoryOperations` that access a remote repository. */
export class RemoteOperations {
    constructor(
        private readonly jj: JjService,
        private readonly backend: GitBackend,
        private readonly branchOperations: BranchOperations,
    ) {}

    async isUpstreamOfHead({ remote, name }: GitUpstream): Promise<boolean> {
        const { upstream } = await this.backend.branches.getHead();
        return upstream?.remote === remote && upstream.name === name;
    }

    async fetch(source?: string | GitFetchOptions, sourceRef?: string): Promise<void> {
        const { remote, ref } = typeof source === 'object' ? source : { remote: source, ref: sourceRef };
        if (ref === undefined) {
            return this.followHead(() => this.jj.fetchBookmarks({ remote }));
        }
        const upstreamRemote = remote ?? (await this.backend.branches.getHead()).upstream?.remote;
        if (upstreamRemote === undefined) {
            throw new Error(`Cannot fetch '${ref}': no remote is given and the current branch has no upstream`);
        }
        const { name, destination } = parseFetchRefspec(ref, upstreamRemote);
        await this.followHead(() => this.fetchBranch({ remote: upstreamRemote, name }, destination));
    }

    async pull(): Promise<void> {
        const { name, upstream } = await this.backend.branches.getHead();
        if (name === undefined || upstream === undefined) {
            throw new Error(describeMissingUpstream(name));
        }
        await this.followHead(() => this.fetchBranch(upstream, name));
    }

    async push(remote?: string, ref?: string, setUpstream = false): Promise<void> {
        const { branches } = this.backend;
        const head = await branches.getHead();
        const [source, destination] = (ref ?? 'HEAD').split(':').map(toLocalName);
        const name = source === 'HEAD' ? head.name : source;
        const target = remote ?? head.upstream?.remote;
        if (name === undefined || target === undefined) {
            throw new Error(describeMissingUpstream(name));
        }
        const remoteName = destination ?? (ref === undefined ? head.upstream?.name : undefined) ?? name;
        if (remoteName !== name) {
            throw new Error(`jj cannot push the bookmark '${name}' as '${remoteName}': the names must be equal`);
        }
        if ((await branches.findLocal(name)) === undefined) {
            throw new NoSuchBranchError(name);
        }
        await this.jj.pushBookmark(name, target);
        if (setUpstream) {
            await this.branchOperations.setBranchUpstream(name, `${target}/${name}`);
        }
    }

    /** Fetches `upstream`, then moves the local bookmark `destination` there unless that would drop its commits. */
    private async fetchBranch(upstream: GitUpstream, destination: string | undefined): Promise<void> {
        const { branches, store } = this.backend;
        const previous = await branches.findRemote(upstream);
        await this.jj.fetchBookmarks({ remote: upstream.remote, bookmark: upstream.name });
        const fetched = await branches.findRemote(upstream);
        if (fetched === undefined) {
            throw new NoSuchRemoteBranchError(upstream);
        }
        if (destination === undefined) {
            return;
        }
        const local = await branches.findLocal(destination);
        if (local !== undefined && local !== previous) {
            const { ahead, behind } = await store.countDivergence(local, fetched);
            if (behind === 0) {
                return;
            }
            if (ahead > 0) {
                throw new Error(
                    `Bookmark '${destination}' and '${upstream.name}@${upstream.remote}' have diverged: ${ahead} and ${behind} commits. Rebase the bookmark with 'jj rebase'`,
                );
            }
        }
        if (local !== fetched) {
            await this.jj.moveBookmark(destination, fetched);
        }
    }

    /** Runs `change`, then moves the changes above `HEAD` onto the bookmark of `HEAD` if that has left them behind. */
    private async followHead(change: () => Promise<void>): Promise<void> {
        const { branches } = this.backend;
        const head = await branches.getHead();
        const changesAbove = await this.jj.getLog({ revision: `${head.commit}+ & ::@`, omitChanges: true });
        await change();
        const target = head.name === undefined ? undefined : await branches.findLocal(head.name);
        if (head.name === undefined || target === undefined || (await this.isBelowWorkingCopy(target))) {
            return;
        }
        if (changesAbove.length === 0) {
            await this.jj.new({ parents: [target] });
        }
        const merge = changesAbove.find(({ parents }) => parents.length > 1);
        if (merge) {
            throw new Error(
                `Bookmark '${head.name}' has moved, but change ${merge.change_id} merges it with other changes. Move that change with 'jj rebase'`,
            );
        }
        for (const { change_id: changeId } of changesAbove) {
            await this.jj.rebase(changeId, { target, mode: 'source' });
        }
        branches.preferAsHead(head.name);
    }

    private async isBelowWorkingCopy(commit: string): Promise<boolean> {
        return (await this.jj.getLog({ revision: `${commit} & ::@`, omitChanges: true })).length > 0;
    }
}

/** `destination` is absent if the refspec only updates the remote bookmark, which every fetch does. */
function parseFetchRefspec(refspec: string, remote: string): { name: string; destination?: string } {
    const [source, target] = refspec.replace(/^\+/, '').split(':');
    const name = toLocalName(source);
    if (target === undefined || target === `refs/remotes/${remote}/${name}`) {
        return { name };
    }
    const destination = toLocalName(target);
    if (destination.startsWith('refs/')) {
        throw new Error(`JJ View cannot fetch '${name}' into '${target}': it is not a branch`);
    }
    return { name, destination };
}

function describeMissingUpstream(name: string | undefined): string {
    return name === undefined
        ? 'No branch is checked out: no single bookmark is nearest to the working copy'
        : `Branch '${name}' has no upstream. Push it to a remote first`;
}
