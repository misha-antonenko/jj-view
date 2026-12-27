/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { ProcessExitError } from './host/host-system';
import type { JjService } from './jj-service';
import { normalizeRepoSeparators, pathIsAbsolute, pathJoin, pathRelative } from './path-utils';

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const NO_MERGE_BASE_EXIT_CODE = 1;
const COMMIT_FORMAT = ['%H', '%P', '%an', '%ae', '%aI', '%cI', '%B'].join('%x00');

export interface GitStoreCommit {
    readonly hash: string;
    readonly parents: string[];
    readonly authorName: string;
    readonly authorEmail: string;
    readonly authorDate: Date;
    readonly commitDate: Date;
    readonly message: string;
}

export interface GitStoreFileChange {
    readonly status: string;
    readonly path: string;
    readonly renamedPath?: string;
}

/**
 * The Git objects and configuration that back a jj repository.
 *
 * Works for colocated and non-colocated repositories. Paths may be absolute or relative to the repository root.
 * Every method rejects with the error of the failed Git command unless stated otherwise.
 * No method modifies commits, references or the working copy.
 */
export class GitObjectStore {
    constructor(private readonly jj: JjService) {}

    async listConfig(): Promise<{ key: string; value: string }[]> {
        const output = await this.run(['config', '--list', '-z']);
        return output
            .split('\0')
            .filter((entry) => entry.length > 0)
            .map((entry) => {
                const separator = entry.indexOf('\n');
                return separator === -1
                    ? { key: entry, value: '' }
                    : { key: entry.slice(0, separator), value: entry.slice(separator + 1) };
            });
    }

    async setConfig(key: string, value: string): Promise<void> {
        await this.run(['config', '--local', '--', key, value]);
    }

    async readCommit(ref: string): Promise<GitStoreCommit> {
        const output = await this.run(['show', '--no-patch', `--format=${COMMIT_FORMAT}`, '--end-of-options', ref]);
        const [hash, parents, authorName, authorEmail, authorDate, commitDate, message] = output.split('\0');
        return {
            hash,
            parents: parents.split(' ').filter((parent) => parent.length > 0),
            authorName,
            authorEmail,
            authorDate: new Date(authorDate),
            commitDate: new Date(commitDate),
            message: message.trimEnd(),
        };
    }

    /** Resolves to `undefined` if the commits have no common ancestor. */
    async findMergeBase(ref1: string, ref2: string): Promise<string | undefined> {
        try {
            return (await this.run(['merge-base', ref1, ref2])).trim();
        } catch (error) {
            if (error instanceof ProcessExitError && error.exitCode === NO_MERGE_BASE_EXIT_CODE) {
                return undefined;
            }
            throw error;
        }
    }

    async countDivergence(local: string, remote: string): Promise<{ ahead: number; behind: number }> {
        const output = await this.run(['rev-list', '--left-right', '--count', `${local}...${remote}`]);
        const [ahead, behind] = output.trim().split(/\s+/).map(Number);
        return { ahead, behind };
    }

    async readFile(ref: string, path: string): Promise<string> {
        return this.run(['show', '--end-of-options', `${ref}:${this.toRepositoryPath(path)}`]);
    }

    async describeFile(ref: string, path: string): Promise<{ mode: string; object: string; size: number }> {
        const repositoryPath = this.toRepositoryPath(path);
        const output = await this.run(['ls-tree', '--full-tree', '-l', '-z', ref, '--', repositoryPath]);
        const match = /^(\d+) \w+ ([0-9a-f]+) +(\d+|-)\t/.exec(output);
        if (!match) {
            throw new Error(`File '${repositoryPath}' does not exist in commit ${ref}`);
        }
        const [, mode, object, size] = match;
        return { mode, object, size: size === '-' ? 0 : Number(size) };
    }

    async writeBlob(content: string): Promise<string> {
        const { fs, process: host, platform } = this.jj.system;
        const directory = await fs.mkdtemp('jj-view-blob-');
        try {
            const file = pathJoin([directory, 'content'], platform);
            await fs.writeTextFile(file, content);
            const result = await host.execFile('git', [
                ...(await this.globalArguments()),
                'hash-object',
                '-w',
                '--no-filters',
                '--',
                file,
            ]);
            return result.stdout.trim();
        } finally {
            await fs.rm(directory, { recursive: true, force: true });
        }
    }

    /** `range` is one or two revisions or blobs in the syntax of `git diff`. */
    async diff(range: readonly string[], path?: string): Promise<string> {
        return this.run([
            'diff',
            '--no-ext-diff',
            '--no-color',
            ...range,
            ...(path === undefined ? [] : ['--', this.toRepositoryPath(path)]),
        ]);
    }

    /** `range` is one or two revisions in the syntax of `git diff`. */
    async listChanges(range: readonly string[]): Promise<GitStoreFileChange[]> {
        const output = await this.run(['diff', '--name-status', '-z', '-M', '--no-ext-diff', ...range, '--']);
        const fields = output.split('\0');
        const changes: GitStoreFileChange[] = [];
        for (let index = 0; index + 1 < fields.length; ) {
            const status = fields[index][0];
            if (status === 'R' || status === 'C') {
                changes.push({ status, path: fields[index + 1], renamedPath: fields[index + 2] });
                index += 3;
            } else {
                changes.push({ status, path: fields[index + 1] });
                index += 2;
            }
        }
        return changes;
    }

    private toRepositoryPath(path: string): string {
        const { platform } = this.jj.system;
        const relative = pathIsAbsolute(path, platform) ? pathRelative(this.jj.workspaceRoot, path, platform) : path;
        return normalizeRepoSeparators(relative, platform);
    }

    private async globalArguments(): Promise<string[]> {
        const gitRoot = await this.jj.getGitRoot();
        if (!gitRoot) {
            throw new Error(`Repository ${this.jj.workspaceRoot} is not backed by Git`);
        }
        return ['--no-pager', '--no-optional-locks', '--literal-pathspecs', `--git-dir=${gitRoot}`];
    }

    private async run(args: readonly string[]): Promise<string> {
        const result = await this.jj.system.process.execFile('git', [...(await this.globalArguments()), ...args], {
            cwd: this.jj.workspaceRoot,
            maxBuffer: MAX_OUTPUT_BYTES,
            timeout: TIMEOUT_MS,
        });
        return result.stdout;
    }
}
