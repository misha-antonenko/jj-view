/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const [scenario, wrapperPath, bindingPath, watchedDir] = process.argv.slice(2);
const watcher = require(wrapperPath).createWrapper(require(bindingPath));
const options = { backend: 'inotify' };

function countInotifyInstances() {
    return fs.readdirSync('/proc/self/fd').filter((fd) => {
        try {
            return fs.readlinkSync(`/proc/self/fd/${fd}`).includes('inotify');
        } catch {
            return false;
        }
    }).length;
}

async function interruptBySignals() {
    const concurrentSpawns = 8;
    const spawnsPerWorker = 400;
    let errorCount = 0;
    let eventCount = 0;
    process.on('SIGCHLD', () => {});
    await watcher.subscribe(
        watchedDir,
        (error) => {
            if (error) {
                errorCount++;
            } else {
                eventCount++;
            }
        },
        options,
    );
    await Promise.all(
        Array.from({ length: concurrentSpawns }, async () => {
            for (let i = 0; i < spawnsPerWorker; i++) {
                await new Promise((resolve) => spawn('/bin/true', { stdio: 'ignore' }).on('exit', resolve));
            }
        }),
    );
    fs.writeFileSync(path.join(watchedDir, 'after-signals'), '');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return { errorCount, hasEvents: eventCount > 0, inotifyInstances: countInotifyInstances() };
}

async function exhaustDescriptors() {
    const fillers = [];
    try {
        for (;;) {
            fillers.push(fs.openSync('/dev/null', 'r'));
        }
    } catch (error) {
        if (error.code !== 'EMFILE') {
            throw error;
        }
    }
    const firstError = await watcher
        .subscribe(watchedDir, () => {}, options)
        .then(
            () => null,
            (error) => error.message,
        );
    for (const fd of fillers) {
        fs.closeSync(fd);
    }
    const subscription = await watcher.subscribe(watchedDir, () => {}, options);
    const inotifyInstances = countInotifyInstances();
    await subscription.unsubscribe();
    return { firstError, inotifyInstances, inotifyInstancesAfterUnsubscribe: countInotifyInstances() };
}

const scenarios = { interruptBySignals, exhaustDescriptors };

scenarios[scenario]().then(
    (result) => {
        fs.writeSync(1, JSON.stringify(result));
        process.exit(0);
    },
    (error) => {
        fs.writeSync(2, String(error.stack));
        process.exit(1);
    },
);
