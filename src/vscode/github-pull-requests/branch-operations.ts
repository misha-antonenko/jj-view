/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { JjService } from '../../core/jj-service';
import { pathIsAbsolute, pathRelative } from '../../core/path-utils';
import type { GitRepositoryState } from './git-provider-types';
import { NoSuchBranchError, parseRemoteBranch, toLocalName } from './jj-branches';
import type { GitBackend } from './jj-git-repository';

const JJ_REMOTE_SETTINGS = ['url', 'pushurl', 'fetch'];
const UPSTREAM_SETTINGS = ['remote', 'merge'];

/** Implements the operations of `GitRepositoryOperations` that do not access a remote repository. */
export class BranchOperations {
    constructor(
        private readonly jj: JjService,
        private readonly backend: GitBackend,
        private readonly getState: () => GitRepositoryState,
    ) {}

    async checkout(target: string): Promise<void> {
        if (pathIsAbsolute(target, this.jj.system.platform)) {
            return this.clean([target]);
        }
        const { branches, store } = this.backend;
        const [head, branchCommit] = await Promise.all([branches.getHead(), branches.findLocal(target)]);
        const commit = branchCommit ?? (await store.readCommit(await branches.resolveRevision(target))).hash;
        if (commit !== head.commit) {
            await this.jj.new({ parents: [commit] });
        }
        if (branchCommit !== undefined) {
            branches.preferAsHead(toLocalName(target));
        }
    }

    async clean(paths: readonly string[]): Promise<void> {
        const { HEAD, workingTreeChanges } = this.getState();
        const originalPaths = workingTreeChanges
            .filter(({ uri }) => paths.some((path) => this.isSameFile(path, uri.fsPath)))
            .map(({ originalUri }) => originalUri.fsPath);
        await this.jj.restore([...new Set([...paths, ...originalPaths])], {
            from: HEAD?.commit,
            into: '@',
            exact: true,
        });
    }

    async createBranch(name: string, checkout: boolean, ref?: string): Promise<void> {
        const { branches } = this.backend;
        const start =
            ref === undefined
                ? ((await branches.getPushedCommit(name)) ?? (await branches.resolveRevision('HEAD')))
                : await branches.resolveRevision(ref);
        await this.jj.createBookmark(name, start);
        if (checkout) {
            await this.checkout(name);
        }
    }

    async deleteBranch(branch: string): Promise<void> {
        const name = toLocalName(branch);
        if ((await this.backend.branches.findLocal(name)) === undefined) {
            throw new NoSuchBranchError(name);
        }
        await this.jj.forgetBookmark(name);
        await this.backend.configuration.removeWhere(({ key }) => getSection(key) === `branch.${name}`);
    }

    async setBranchUpstream(name: string, upstream: string): Promise<void> {
        const { branches, configuration, store } = this.backend;
        const { remote, name: remoteName } = parseRemoteBranch(upstream);
        const [local, target] = await Promise.all([
            branches.findLocal(name),
            branches.findRemote({ remote, name: remoteName }),
        ]);
        if (local === undefined || target === undefined) {
            throw new NoSuchBranchError(local === undefined ? name : upstream);
        }
        await configuration.write(`branch.${name}.remote`, remote);
        await configuration.write(`branch.${name}.merge`, `refs/heads/${remoteName}`);
        const { behind } = await store.countDivergence(local, target);
        if (name === remoteName && behind === 0) {
            await this.jj.trackBookmark(name, remote);
        }
    }

    addRemote(name: string, url: string): Promise<void> {
        return this.jj.addGitRemote(name, url);
    }

    async removeRemote(name: string): Promise<void> {
        const remotes = await this.jj.getGitRemotes();
        if (!remotes.some((remote) => remote.name === name)) {
            throw new Error(`No such remote: '${name}'`);
        }
        const { configuration } = this.backend;
        const upstreamSections = (await configuration.list(['--local']))
            .filter(({ key, value }) => key.startsWith('branch.') && getVariable(key) === 'remote' && value === name)
            .map(({ key }) => getSection(key));
        await configuration.removeWhere(({ key }) => {
            const [section, variable] = [getSection(key), getVariable(key)];
            return section === `remote.${name}`
                ? !JJ_REMOTE_SETTINGS.includes(variable)
                : upstreamSections.includes(section) && UPSTREAM_SETTINGS.includes(variable);
        });
        await this.jj.removeGitRemote(name);
    }

    private isSameFile(first: string, second: string): boolean {
        return pathRelative(first, second, this.jj.system.platform) === '';
    }
}

function getSection(key: string): string {
    return key.slice(0, key.lastIndexOf('.'));
}

function getVariable(key: string): string {
    return key.slice(key.lastIndexOf('.') + 1);
}
