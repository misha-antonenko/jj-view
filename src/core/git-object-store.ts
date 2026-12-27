/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { BackingGit } from './backing-git';
import { ProcessExitError } from './host/host-system';
import { pathJoin } from './path-utils';

const NO_MERGE_BASE_EXIT_CODE = 1;
const FIELD_SEPARATOR = '\x1f';
const COMMIT_SEPARATOR = '\0';
const COMMIT_FORMAT = ['%H', '%P', '%an', '%ae', '%aI', '%cI', '%B'].join('%x1f');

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
 * The Git objects that back a jj repository.
 *
 * Paths may be absolute or relative to the repository root.
 * Every method rejects with the error of the failed Git command unless stated otherwise.
 * No method modifies commits, references or the working copy.
 */
export class GitObjectStore {
    constructor(private readonly git: BackingGit) {}

    async readCommit(ref: string): Promise<GitStoreCommit> {
        const [commit] = await this.listCommits(ref, 1);
        return commit;
    }

    /** `range` is a revision or range in the syntax of `git log`. Newest commits come first. */
    async listCommits(range: string, maximumCount: number, path?: string): Promise<GitStoreCommit[]> {
        const output = await this.git.run([
            'log',
            '-z',
            `--max-count=${maximumCount}`,
            `--format=${COMMIT_FORMAT}`,
            '--end-of-options',
            range,
            '--',
            ...(path === undefined ? [] : [this.git.toRepositoryPath(path)]),
        ]);
        return output
            .split(COMMIT_SEPARATOR)
            .filter((record) => record.length > 0)
            .map(parseCommit);
    }

    /** Resolves to `undefined` if the commits have no common ancestor. */
    async findMergeBase(ref1: string, ref2: string): Promise<string | undefined> {
        try {
            return (await this.git.run(['merge-base', ref1, ref2])).trim();
        } catch (error) {
            if (error instanceof ProcessExitError && error.exitCode === NO_MERGE_BASE_EXIT_CODE) {
                return undefined;
            }
            throw error;
        }
    }

    async countDivergence(local: string, remote: string): Promise<{ ahead: number; behind: number }> {
        const output = await this.git.run(['rev-list', '--left-right', '--count', `${local}...${remote}`]);
        const [ahead, behind] = output.trim().split(/\s+/).map(Number);
        return { ahead, behind };
    }

    async readFile(ref: string, path: string): Promise<string> {
        return this.git.run(['show', '--end-of-options', `${ref}:${this.git.toRepositoryPath(path)}`]);
    }

    async describeFile(ref: string, path: string): Promise<{ mode: string; object: string; size: number }> {
        const repositoryPath = this.git.toRepositoryPath(path);
        const output = await this.git.run(['ls-tree', '--full-tree', '-l', '-z', ref, '--', repositoryPath]);
        const match = /^(\d+) \w+ ([0-9a-f]+) +(\d+|-)\t/.exec(output);
        if (!match) {
            throw new Error(`File '${repositoryPath}' does not exist in commit ${ref}`);
        }
        const [, mode, object, size] = match;
        return { mode, object, size: size === '-' ? 0 : Number(size) };
    }

    /** The content is stored exactly as given. */
    writeBlob(content: string): Promise<string> {
        const { fs, platform } = this.git.jj.system;
        return this.git.withTemporaryDirectory(async (directory) => {
            const file = pathJoin([directory, 'content'], platform);
            await fs.writeTextFile(file, content);
            return (await this.git.run(['hash-object', '-w', '--no-filters', '--', file])).trim();
        });
    }

    /** Resolves to the exact bytes of the blob. */
    readBlob(object: string): Promise<Uint8Array> {
        const { fs, platform } = this.git.jj.system;
        return this.git.withTemporaryDirectory(async (directory) => {
            const file = (await this.git.run(['unpack-file', object], directory)).trim();
            return fs.readBinaryFile(pathJoin([directory, file], platform));
        });
    }

    /** `range` is one or two revisions or blobs in the syntax of `git diff`. */
    async diff(range: readonly string[], path?: string): Promise<string> {
        return this.git.run([
            'diff',
            '--no-ext-diff',
            '--no-color',
            ...range,
            ...(path === undefined ? [] : ['--', this.git.toRepositoryPath(path)]),
        ]);
    }

    /** `range` is one or two revisions in the syntax of `git diff`. */
    async listChanges(range: readonly string[]): Promise<GitStoreFileChange[]> {
        const output = await this.git.run(['diff', '--name-status', '-z', '-M', '--no-ext-diff', ...range, '--']);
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
}

function parseCommit(record: string): GitStoreCommit {
    const [hash, parents, authorName, authorEmail, authorDate, commitDate, ...message] = record.split(FIELD_SEPARATOR);
    return {
        hash,
        parents: parents.split(' ').filter((parent) => parent.length > 0),
        authorName,
        authorEmail,
        authorDate: new Date(authorDate),
        commitDate: new Date(commitDate),
        message: message.join(FIELD_SEPARATOR).trimEnd(),
    };
}
