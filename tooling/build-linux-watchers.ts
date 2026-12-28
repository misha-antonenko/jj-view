/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as cp from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

interface LinuxWatcherTarget {
    /** The suffix of the `@parcel/watcher-linux-*` package. */
    readonly name: string;
    readonly zigTarget: string;
}

const MINIMUM_GLIBC = '2.17';
export const LINUX_WATCHER_TARGETS: readonly LinuxWatcherTarget[] = [
    { name: 'x64-glibc', zigTarget: `x86_64-linux-gnu.${MINIMUM_GLIBC}` },
    { name: 'arm64-glibc', zigTarget: `aarch64-linux-gnu.${MINIMUM_GLIBC}` },
    { name: 'arm-glibc', zigTarget: `arm-linux-gnueabihf.${MINIMUM_GLIBC}` },
    { name: 'x64-musl', zigTarget: 'x86_64-linux-musl' },
    { name: 'arm64-musl', zigTarget: 'aarch64-linux-musl' },
    { name: 'arm-musl', zigTarget: 'arm-linux-musleabihf' },
];

const ZIG = ['tool', 'run', '--quiet', '--from', 'ziglang==0.17.1', 'python-zig', 'c++'];
const ROOT_DIRECTORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIRECTORY = path.join(ROOT_DIRECTORY, 'node_modules', '.cache', 'linux-watchers');
const EXPORTED_SYMBOLS = '{ global: napi_register_module_v1; node_api_module_get_api_version_v1; local: *; };\n';
const SOURCES = [
    'binding.cc',
    'Watcher.cc',
    'Backend.cc',
    'DirTree.cc',
    'Glob.cc',
    'Debounce.cc',
    'watchman/BSER.cc',
    'watchman/WatchmanBackend.cc',
    'shared/BruteForceBackend.cc',
    'linux/InotifyBackend.cc',
    'unix/legacy.cc',
];
const COMPILER_OPTIONS = [
    '-shared',
    '-fPIC',
    '-O2',
    '-s',
    '-std=c++17',
    '-fexceptions',
    '-fstack-protector-strong',
    '-fvisibility=hidden',
    '-DNAPI_DISABLE_CPP_EXCEPTIONS',
    '-DWATCHMAN',
    '-DINOTIFY',
    '-DBRUTE_FORCE',
];

const require = createRequire(import.meta.url);
const watcherDirectory = path.dirname(require.resolve('@parcel/watcher/package.json'));
const sourceDirectory = path.join(watcherDirectory, 'src');
const includeDirectories = [
    path.dirname(createRequire(path.join(watcherDirectory, 'package.json')).resolve('node-addon-api')),
    path.join(path.dirname(require.resolve('node-api-headers/package.json')), 'include'),
];

/**
 * Compiles the patched `@parcel/watcher` for `target` on any build host and resolves to the path of the binary.
 *
 * The binary needs only the C library of the target, in the case of glibc of version 2.17 or later.
 * Unchanged sources and options are compiled once.
 * Rejects if `uv`, which provides the compiler, is not installed.
 */
async function buildLinuxWatcher({ name, zigTarget }: LinuxWatcherTarget): Promise<string> {
    const options = ['-target', zigTarget, ...COMPILER_OPTIONS];
    const directory = path.join(CACHE_DIRECTORY, computeInputHash(options));
    const output = path.join(directory, `${name}.node`);
    if (fs.existsSync(output)) {
        return output;
    }
    fs.mkdirSync(directory, { recursive: true });
    const exportsFile = path.join(directory, `${name}.exports`);
    fs.writeFileSync(exportsFile, EXPORTED_SYMBOLS);
    const partialOutput = `${output}.partial`;
    const args = [
        ...ZIG,
        ...options,
        ...includeDirectories.flatMap((include) => ['-I', include]),
        ...SOURCES.map((source) => path.join(sourceDirectory, source)),
        `-Wl,--version-script=${exportsFile}`,
        '-o',
        partialOutput,
    ];
    try {
        await promisify(cp.execFile)('uv', args, { maxBuffer: 64 * 1024 * 1024 });
    } catch (error: unknown) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            throw new Error(
                `Building the Linux file watcher needs 'uv'. Install it: https://docs.astral.sh/uv/getting-started/installation/`,
            );
        }
        throw error;
    }
    fs.renameSync(partialOutput, output);
    return output;
}

function computeInputHash(options: readonly string[]): string {
    const hash = crypto.createHash('sha256').update(JSON.stringify([ZIG, options, EXPORTED_SYMBOLS]));
    for (const directory of [sourceDirectory, ...includeDirectories]) {
        const files = fs.readdirSync(directory, { recursive: true, encoding: 'utf8' }).sort();
        for (const file of files.filter((name) => /\.(cc|h|hh)$/.test(name))) {
            hash.update(file).update(fs.readFileSync(path.join(directory, file)));
        }
    }
    return hash.digest('hex').slice(0, 16);
}

function getHostTargets(): LinuxWatcherTarget[] {
    return LINUX_WATCHER_TARGETS.filter(
        ({ name }) => process.platform === 'linux' && name.startsWith(`${process.arch}-`),
    );
}

/** Usage: `node tooling/build-linux-watchers.ts [--all]`. Without `--all` only the watchers for the host are built. */
async function main(): Promise<void> {
    const targets = process.argv.includes('--all') ? LINUX_WATCHER_TARGETS : getHostTargets();
    await Promise.all(
        targets.map(async (target) => {
            const binary = await buildLinuxWatcher(target);
            const packageDirectory = path.join(
                ROOT_DIRECTORY,
                'dist/node_modules/@parcel',
                `watcher-linux-${target.name}`,
            );
            fs.copyFileSync(binary, path.join(packageDirectory, 'watcher.node'));
            console.log(`[build] Installed the patched watcher for linux-${target.name}`);
        }),
    );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main();
}
