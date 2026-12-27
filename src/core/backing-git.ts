/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { JjService } from './jj-service';
import { normalizeRepoSeparators, pathIsAbsolute, pathRelative } from './path-utils';

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

/**
 * Runs Git commands on the Git repository that backs a jj repository.
 *
 * Works for colocated and non-colocated repositories.
 * Callers must not run commands that modify commits, references or the working copy.
 */
export class BackingGit {
    constructor(readonly jj: JjService) {}

    /**
     * Resolves to the standard output. Rejects with the error of the failed command.
     * `directory` is the working directory and defaults to the workspace root.
     */
    async run(args: readonly string[], directory: string = this.jj.workspaceRoot): Promise<string> {
        const gitRoot = await this.jj.getGitRoot();
        if (!gitRoot) {
            throw new Error(`Repository ${this.jj.workspaceRoot} is not backed by Git`);
        }
        const globalArguments = ['--no-pager', '--no-optional-locks', '--literal-pathspecs', `--git-dir=${gitRoot}`];
        const result = await this.jj.system.process.execFile('git', [...globalArguments, ...args], {
            cwd: directory,
            maxBuffer: MAX_OUTPUT_BYTES,
            timeout: TIMEOUT_MS,
        });
        return result.stdout;
    }

    /** `path` is absolute or relative to the repository root. */
    toRepositoryPath(path: string): string {
        const { platform } = this.jj.system;
        const relative = pathIsAbsolute(path, platform) ? pathRelative(this.jj.workspaceRoot, path, platform) : path;
        return normalizeRepoSeparators(relative, platform);
    }

    /** Runs `action` with a temporary directory that is removed afterwards. */
    async withTemporaryDirectory<T>(action: (directory: string) => Promise<T>): Promise<T> {
        const { fs } = this.jj.system;
        const directory = await fs.mkdtemp('jj-view-git-');
        try {
            return await action(directory);
        } finally {
            await fs.rm(directory, { recursive: true, force: true });
        }
    }
}
