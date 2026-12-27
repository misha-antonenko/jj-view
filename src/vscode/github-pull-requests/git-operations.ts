/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { JjRepository } from '../../core/jj-repository';
import { BranchOperations } from './branch-operations';
import type { GitRepositoryOperations } from './git-provider-types';
import type { GitBackend, JjGitRepository } from './jj-git-repository';
import { RemoteOperations } from './remote-operations';

/** The operations run one after another in the order of the calls. A call that does nothing does not change `state`. */
export function createGitOperations(
    repository: JjRepository,
    backend: GitBackend,
    reads: JjGitRepository,
): GitRepositoryOperations {
    const { jj } = repository;
    const branches = new BranchOperations(jj, backend, () => reads.state);
    const remotes = new RemoteOperations(jj, backend, branches);
    let lastOperation: Promise<unknown> = Promise.resolve();

    const run = (operation: () => Promise<void>): Promise<void> => {
        const result = lastOperation.then(operation).finally(async () => {
            await repository.refresh({ reason: 'git operation' });
            await reads.refresh();
        });
        lastOperation = result.catch(() => {});
        return result;
    };

    return {
        checkout: (target) => run(() => branches.checkout(target)),
        clean: (paths) => run(() => branches.clean(paths)),
        createBranch: (name, checkout, ref) => run(() => branches.createBranch(name, checkout, ref)),
        deleteBranch: (name) => run(() => branches.deleteBranch(name)),
        setBranchUpstream: (name, upstream) => run(() => branches.setBranchUpstream(name, upstream)),
        addRemote: (name, url) => run(() => branches.addRemote(name, url)),
        removeRemote: (name) => run(() => branches.removeRemote(name)),
        fetch: async (source, ref) => {
            if (typeof source !== 'string' || !(await remotes.isUpstreamOfHead({ remote: source, name: ref ?? '' }))) {
                await run(() => remotes.fetch(source, ref));
            }
        },
        pull: () => run(() => remotes.pull()),
        push: (remote, ref, setUpstream) => run(() => remotes.push(remote, ref, setUpstream)),
    };
}
