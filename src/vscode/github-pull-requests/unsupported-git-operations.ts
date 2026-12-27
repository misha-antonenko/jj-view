/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

function reject(operation: string): () => Promise<never> {
    return () =>
        Promise.reject(new Error(`JJ View does not support the Git operation '${operation}' in jj repositories`));
}

/** Every operation rejects with an error that names it and leaves the repository unchanged. */
export const unsupportedGitOperations = {
    add: reject('add'),
    addRemote: reject('addRemote'),
    apply: reject('apply'),
    blame: reject('blame'),
    buffer: reject('buffer'),
    checkout: reject('checkout'),
    clean: reject('clean'),
    commit: reject('commit'),
    createBranch: reject('createBranch'),
    deleteBranch: reject('deleteBranch'),
    detectObjectType: reject('detectObjectType'),
    diff: reject('diff'),
    diffIndexWith: reject('diffIndexWith'),
    diffIndexWithHEAD: reject('diffIndexWithHEAD'),
    fetch: reject('fetch'),
    getBranchBase: reject('getBranchBase'),
    getBranches: reject('getBranches'),
    getRefs: reject('getRefs'),
    log: reject('log'),
    merge: reject('merge'),
    mergeAbort: reject('mergeAbort'),
    pull: reject('pull'),
    push: reject('push'),
    removeRemote: reject('removeRemote'),
    renameRemote: reject('renameRemote'),
    setBranchUpstream: reject('setBranchUpstream'),
};
