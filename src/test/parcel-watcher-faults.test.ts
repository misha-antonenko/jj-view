/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const DESCRIPTOR_LIMIT = 128;
const CHILD_TIMEOUT_MS = 15000;
const CHILD_SCRIPT = path.join(__dirname, 'fixtures', 'watcher-fault-child.cjs');
const REPOSITORY_ROOT = path.join(__dirname, '..', '..');
const WRAPPER_PATH = createRequire(__filename).resolve('@parcel/watcher/wrapper');
const BUNDLED_BINDING_PATH = path.join(
    REPOSITORY_ROOT,
    'dist',
    'node_modules',
    '@parcel',
    `watcher-linux-${process.arch}-glibc`,
    'watcher.node',
);

describe.runIf(process.platform === 'linux')('bundled @parcel/watcher fault handling', () => {
    let watchedDir: string;

    beforeEach(() => {
        watchedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-faults-'));
    });

    afterEach(() => {
        fs.rmSync(watchedDir, { recursive: true, force: true });
    });

    async function runScenario(scenario: string): Promise<unknown> {
        const { stdout } = await promisify(execFile)(
            '/bin/sh',
            [
                '-c',
                `ulimit -n ${DESCRIPTOR_LIMIT}; exec "$0" "$@"`,
                process.execPath,
                CHILD_SCRIPT,
                scenario,
                WRAPPER_PATH,
                BUNDLED_BINDING_PATH,
                watchedDir,
            ],
            { timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL' },
        );
        return JSON.parse(stdout);
    }

    it('keeps watching with one inotify instance when signals interrupt it', async () => {
        expect(await runScenario('interruptBySignals')).toEqual({
            errorCount: 0,
            hasEvents: true,
            inotifyInstances: 1,
        });
    });

    it('rejects a subscription it cannot start, then recovers', async () => {
        expect(await runScenario('exhaustDescriptors')).toEqual({
            firstError: expect.stringContaining('Too many open files'),
            inotifyInstances: 1,
            inotifyInstancesAfterUnsubscribe: 0,
        });
    });
});
