/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { BackingGit } from '../../core/backing-git';
import { GitConfiguration } from '../../core/git-configuration';
import { GitObjectStore } from '../../core/git-object-store';
import type { JjRepository } from '../../core/jj-repository';
import type { LoggerChannel } from '../../utils/output-channel';
import { JjBranches } from './jj-branches';
import { JjGitRepository } from './jj-git-repository';
import { unsupportedGitOperations } from './unsupported-git-operations';

/** `repository` must be backed by Git. */
export function createGitRepository(repository: JjRepository, logger: LoggerChannel) {
    const git = new BackingGit(repository.jj);
    const store = new GitObjectStore(git);
    const configuration = new GitConfiguration(git);
    const branches = new JjBranches(repository.jj, store, configuration);
    return Object.assign(
        new JjGitRepository(repository, { store, configuration, branches }, logger),
        unsupportedGitOperations,
    );
}
