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
    apply: reject('apply'),
    blame: reject('blame'),
    commit: reject('commit'),
    diff: reject('diff'),
    diffIndexWith: reject('diffIndexWith'),
    diffIndexWithHEAD: reject('diffIndexWithHEAD'),
    getBranchBase: reject('getBranchBase'),
    merge: reject('merge'),
    mergeAbort: reject('mergeAbort'),
    renameRemote: reject('renameRemote'),
};
