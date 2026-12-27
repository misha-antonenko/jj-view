/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { BackingGit } from './backing-git';

export interface GitConfigurationEntry {
    readonly key: string;
    readonly value: string;
}

/** The configuration of the Git repository that backs a jj repository. */
export class GitConfiguration {
    constructor(private readonly git: BackingGit) {}

    /** `scope` limits the files that are read, in the syntax of `git config`. */
    async list(scope: readonly string[] = []): Promise<GitConfigurationEntry[]> {
        const output = await this.git.run(['config', ...scope, '--list', '-z']);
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

    /** Resolves to `undefined` if `key` is not set. */
    async read(key: string): Promise<string | undefined> {
        const normalizedKey = normalizeKey(key);
        return (await this.list()).findLast((entry) => entry.key === normalizedKey)?.value;
    }

    /** Changes only the configuration of this repository. */
    async write(key: string, value: string): Promise<void> {
        await this.git.run(['config', '--local', '--', key, value]);
    }

    /** Removes every value of every key in this repository's configuration that `isRemoved` accepts. */
    async removeWhere(isRemoved: (entry: GitConfigurationEntry) => boolean): Promise<void> {
        const keys = new Set((await this.list(['--local'])).filter(isRemoved).map(({ key }) => key));
        for (const key of keys) {
            await this.git.run(['config', '--local', '--unset-all', '--', key]);
        }
    }
}

function normalizeKey(key: string): string {
    const first = key.indexOf('.');
    const last = key.lastIndexOf('.');
    return key.slice(0, first).toLowerCase() + key.slice(first, last) + key.slice(last).toLowerCase();
}
