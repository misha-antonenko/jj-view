/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { squashHunkIntoParentCommand, squashSelectionIntoParentCommand } from '../../core/commands/squash-selection';
import type { JjRepository } from '../../core/jj-repository';
import { JjService, NO_OP_LOGGER } from '../../core/jj-service';
import { createDiffUris, Uri } from '../../core/uri-utils';
import { FakeCommandContext } from '../fake-host-environment';
import { ScopedSymlink, ScopedTempDir } from '../scoped-helpers';
import { buildGraph, TestRepo } from '../test-repo';
import { createMock } from '../test-utils';

describe('squash-selection commands', () => {
    let jj: JjService;
    let repo: TestRepo;
    let mockJjRepo: JjRepository;
    let ctx: FakeCommandContext;

    beforeEach(() => {
        repo = new TestRepo();
        repo.init();
        jj = new JjService(repo.path, NO_OP_LOGGER);

        mockJjRepo = createMock<JjRepository>({
            jj,
            refresh: vi.fn().mockResolvedValue(undefined),
        });

        ctx = new FakeCommandContext(mockJjRepo);
    });

    afterEach(async () => {
        vi.clearAllMocks();
        await repo.dispose();
    });

    describe('squashHunkIntoParentCommand', () => {
        test('squashes hunk based on index', async () => {
            const fileName = 'file.txt';
            const ids = await buildGraph(repo, [
                {
                    label: 'root',
                    files: { 'initial.txt': 'initial' },
                },
                {
                    label: 'base',
                    parents: ['root'],
                    files: {
                        [fileName]: 'line1\nline2\nline3\nline4\nline5\n',
                        'other.txt': 'original other',
                    },
                },
                {
                    label: 'side',
                    parents: ['base'],
                    files: { 'side.txt': 'side' },
                },
                {
                    label: 'modified',
                    parents: ['base'],
                    files: {
                        [fileName]: 'line1\nmodified2\nline3\nmodified4\nline5\n',
                        'other.txt': 'modified other',
                    },
                },
            ]);
            repo.edit(ids.modified.changeId);

            const uri = Uri.file(path.join(repo.path, fileName));

            await squashHunkIntoParentCommand(ctx, {
                uri,
                ranges: [{ startLine: 3, endLine: 3 }],
            });

            const parentContent = repo.getFileContent('@-', fileName);
            expect(parentContent).toBe('line1\nline2\nline3\nmodified4\nline5\n');

            const wcContent = repo.getFileContent('@', fileName);
            expect(wcContent).toBe('line1\nmodified2\nline3\nmodified4\nline5\n');

            const wcDiffGit = repo.getDiff('@', { git: true });
            expect(wcDiffGit).toContain('+modified2');
            expect(wcDiffGit).not.toContain('+modified4');
        });

        test('calls saveIfDirty before squashing hunk into parent', async () => {
            const fileName = 'dirty-hunk.txt';
            await buildGraph(repo, [
                {
                    label: 'parent',
                    files: { [fileName]: 'line1\nline2\nline3\n' },
                },
                {
                    label: 'child',
                    parents: ['parent'],
                    files: { [fileName]: 'line1\nline2\nline3\n' },
                    isCurrentWorkingCopy: true,
                },
            ]);

            const filePath = path.join(repo.path, fileName);
            const uri = Uri.file(filePath);
            const saveIfDirtySpy = vi.spyOn(ctx.host.documents, 'saveIfDirty').mockImplementation(async (targetUri) => {
                expect(targetUri.toString()).toBe(uri.toString());
                fs.writeFileSync(filePath, 'line1\nmodified2\nline3\n', 'utf8');
            });

            await squashHunkIntoParentCommand(ctx, {
                uri,
                ranges: [{ startLine: 1, endLine: 1 }],
            });

            expect(saveIfDirtySpy).toHaveBeenCalledTimes(1);
            expect(repo.getFileContent('@-', fileName)).toBe('line1\nmodified2\nline3\n');
        });
    });

    describe('squashSelectionIntoParentCommand', () => {
        test('squashes selection from editor', async () => {
            const fileName = 'file.txt';
            const ids = await buildGraph(repo, [
                {
                    label: 'root',
                    files: { 'initial.txt': 'initial' },
                },
                {
                    label: 'base',
                    parents: ['root'],
                    files: {
                        [fileName]: 'line1\nline2\nline3\nline4\nline5\n',
                        'other.txt': 'original other',
                    },
                },
                {
                    label: 'side',
                    parents: ['base'],
                    files: { 'side.txt': 'side' },
                },
                {
                    label: 'modified',
                    parents: ['base'],
                    files: {
                        [fileName]: 'line1\nmodified2\nline3\nmodified4\nline5\n',
                        'other.txt': 'modified other',
                    },
                },
            ]);
            repo.edit(ids.modified.changeId);

            const uri = Uri.file(path.join(repo.path, fileName)).with({
                query: 'jj-revision=@',
            });

            await squashSelectionIntoParentCommand(ctx, {
                uri,
                ranges: [{ startLine: 1, endLine: 1 }],
            });

            const parentContent = repo.getFileContent('@-', fileName);
            expect(parentContent).toBe('line1\nmodified2\nline3\nline4\nline5\n');

            const wcDiffGit = repo.getDiff('@', { git: true });
            expect(wcDiffGit).toContain('+modified4');
            expect(wcDiffGit).not.toContain('+modified2');
        });

        test('squashes selection from jj-edit editor', async () => {
            const fileName = 'file.txt';
            const ids = await buildGraph(repo, [
                {
                    label: 'root',
                    files: { [fileName]: 'line1\nline2\nline3\n' },
                },
                {
                    label: 'modified',
                    parents: ['root'],
                    files: {
                        [fileName]: 'line1\nmodified2\nline3\n',
                    },
                },
            ]);

            const uri = Uri.file(path.join(repo.path, fileName)).with({
                scheme: 'jj-edit',
                query: `revision=${ids.modified.changeId}`,
            });

            await squashSelectionIntoParentCommand(ctx, {
                uri,
                ranges: [{ startLine: 1, endLine: 1 }],
            });

            const parentContent = repo.getFileContent(ids.root.changeId, fileName);
            expect(parentContent).toBe('line1\nmodified2\nline3\n');
        });

        test('squashes selection from jj-view diff editor', async () => {
            const fileName = 'file.txt';
            const ids = await buildGraph(repo, [
                {
                    label: 'root',
                    files: { [fileName]: 'line1\nline2\nline3\n' },
                },
                {
                    label: 'modified',
                    parents: ['root'],
                    files: {
                        [fileName]: 'line1\nmodified2\nline3\n',
                    },
                },
            ]);

            const uri = Uri.file(path.join(repo.path, fileName)).with({
                scheme: 'jj-view',
                query: `base=${ids.modified.changeId}&side=right`,
            });

            await squashSelectionIntoParentCommand(ctx, {
                uri,
                ranges: [{ startLine: 1, endLine: 1 }],
            });

            const parentContent = repo.getFileContent(ids.root.changeId, fileName);
            expect(parentContent).toBe('line1\nmodified2\nline3\n');
        });

        test('squashes selection and hunk when workspaceRoot is a symlink and uri uses realpath', async () => {
            using tempContainer = new ScopedTempDir(path.join(os.tmpdir(), 'jj-view-cmd-sym-'));
            const symlinkRoot = path.join(tempContainer.path, 'ws-link');
            using _wsLink = new ScopedSymlink(
                symlinkRoot,
                repo.path,
                process.platform === 'win32' ? 'junction' : 'dir',
            );

            const symlinkJj = new JjService(symlinkRoot, NO_OP_LOGGER);
            const symlinkRepo = createMock<JjRepository>({
                jj: symlinkJj,
                refresh: vi.fn().mockResolvedValue(undefined),
            });
            const symlinkCtx = new FakeCommandContext(symlinkRepo);

            const fileName = 'sym.txt';
            await buildGraph(repo, [
                { label: 'parent', files: { [fileName]: 'l1\nl2\nl3\nl4\nl5\n' } },
                {
                    label: 'wc',
                    parents: ['parent'],
                    files: { [fileName]: 'l1\nmod2\nl3\nmod4\nl5\n' },
                    isCurrentWorkingCopy: true,
                },
            ]);

            const realFileUri = Uri.file(path.join(repo.path, fileName));
            await squashSelectionIntoParentCommand(symlinkCtx, {
                uri: realFileUri,
                ranges: [{ startLine: 1, endLine: 1 }],
            });
            expect(repo.getFileContent('@-', fileName)).toBe('l1\nmod2\nl3\nl4\nl5\n');

            await squashHunkIntoParentCommand(symlinkCtx, {
                uri: realFileUri,
                ranges: [{ startLine: 3, endLine: 3 }],
            });
            expect(repo.getFileContent('@-', fileName)).toBe('l1\nmod2\nl3\nmod4\nl5\n');
        });

        test('calls saveIfDirty before squashing selection into parent', async () => {
            const fileName = 'dirty-selection.txt';
            await buildGraph(repo, [
                {
                    label: 'parent',
                    files: { [fileName]: 'line1\nline2\nline3\n' },
                },
                {
                    label: 'child',
                    parents: ['parent'],
                    files: { [fileName]: 'line1\nline2\nline3\n' },
                    isCurrentWorkingCopy: true,
                },
            ]);

            const filePath = path.join(repo.path, fileName);
            const uri = Uri.file(filePath);
            await jj.getDiffContent('@', filePath);
            const saveIfDirtySpy = vi.spyOn(ctx.host.documents, 'saveIfDirty').mockImplementation(async (targetUri) => {
                expect(targetUri.toString()).toBe(uri.toString());
                fs.writeFileSync(filePath, 'line1\nmodified2\nline3\n', 'utf8');
            });

            await squashSelectionIntoParentCommand(ctx, {
                uri,
                ranges: [{ startLine: 1, endLine: 1 }],
            });

            expect(saveIfDirtySpy).toHaveBeenCalledTimes(1);
            expect(repo.getFileContent('@-', fileName)).toBe('line1\nmodified2\nline3\n');
        });

        test('invalidates pre-warmed cache even when snapshotWorkingCopy advanced op heads beforehand', async () => {
            const fileName = 'pre-snapshotted.txt';
            await buildGraph(repo, [
                {
                    label: 'parent',
                    files: { [fileName]: 'line1\nline2\nline3\n' },
                },
                {
                    label: 'child',
                    parents: ['parent'],
                    files: { [fileName]: 'line1\nline2\nline3\n' },
                    isCurrentWorkingCopy: true,
                },
            ]);

            const filePath = path.join(repo.path, fileName);
            await jj.getDiffContent('@', filePath);
            fs.writeFileSync(filePath, 'line1\nmodified2\nline3\n', 'utf8');
            await jj.snapshotWorkingCopy();

            await squashSelectionIntoParentCommand(ctx, {
                uri: Uri.file(filePath),
                ranges: [{ startLine: 1, endLine: 1 }],
            });

            expect(repo.getFileContent('@-', fileName)).toBe('line1\nmodified2\nline3\n');
        });

        test('rejects the parent side of a diff, whose line numbers differ', async () => {
            const fileName = 'left-side.txt';
            const ids = await buildGraph(repo, [
                { label: 'parent', files: { [fileName]: 'line1\nline2\n' } },
                {
                    label: 'child',
                    parents: ['parent'],
                    files: { [fileName]: 'added\nline1\nmodified2\n' },
                    isCurrentWorkingCopy: true,
                },
            ]);
            const { leftUri } = createDiffUris({ path: fileName, status: 'modified' }, ids.child.changeId, repo.path);
            const showError = vi.spyOn(ctx.host.ui, 'showErrorMessage');

            await squashSelectionIntoParentCommand(ctx, { uri: leftUri, ranges: [{ startLine: 0, endLine: 0 }] });

            expect(repo.getFileContent('@-', fileName)).toBe('line1\nline2\n');
            expect(showError).toHaveBeenCalledWith(expect.stringContaining('right side'), 'Show Log');
        });

        test.each([
            { name: 'the selection', content: 'modified1\nline2\nline3\n' },
            { name: 'the file', content: 'line1\nline2\nline3\n' },
        ])('fails and changes nothing when $name contains no changes', async ({ content }) => {
            const fileName = 'unchanged.txt';
            await buildGraph(repo, [
                { label: 'parent', files: { [fileName]: 'line1\nline2\nline3\n' } },
                {
                    label: 'child',
                    parents: ['parent'],
                    files: { [fileName]: content },
                    isCurrentWorkingCopy: true,
                },
            ]);
            const showError = vi.spyOn(ctx.host.ui, 'showErrorMessage');

            await squashSelectionIntoParentCommand(ctx, {
                uri: Uri.file(path.join(repo.path, fileName)),
                ranges: [{ startLine: 2, endLine: 2 }],
            });

            expect(repo.getFileContent('@-', fileName)).toBe('line1\nline2\nline3\n');
            expect(showError).toHaveBeenCalledWith(expect.stringContaining('no changes'), 'Show Log');
        });

        test('moves the deletion of a file as a deletion', async () => {
            const fileName = 'deleted.txt';
            const ids = await buildGraph(repo, [
                { label: 'parent', files: { [fileName]: 'line1\nline2\n', 'other.txt': 'other' } },
                { label: 'child', parents: ['parent'], isCurrentWorkingCopy: true },
            ]);
            repo.deleteFile(fileName);
            repo.snapshot();
            const { rightUri } = createDiffUris({ path: fileName, status: 'deleted' }, ids.child.changeId, repo.path);

            await squashSelectionIntoParentCommand(ctx, {
                uri: rightUri,
                ranges: [{ startLine: 0, endLine: 0, isCursor: true }],
            });

            expect(repo.listFiles(ids.parent.changeId)).toEqual(['other.txt']);
        });

        const tenLines = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'];
        test.each([
            {
                name: 'keeps CRLF line endings',
                base: `${tenLines.join('\r\n')}\r\n`,
                child: `one\r\n${tenLines.slice(1).join('\r\n')}\r\n`,
                line: 0,
                expected: `one\r\n${tenLines.slice(1).join('\r\n')}\r\n`,
            },
            {
                name: 'keeps a missing final newline when the last line is unchanged',
                base: 'a\nb\nc',
                child: 'A\nb\nc',
                line: 0,
                expected: 'A\nb\nc',
            },
            {
                name: 'keeps a missing final newline when only the last line moves',
                base: 'a\nb\nc',
                child: 'A\nb\nC',
                line: 2,
                expected: 'a\nb\nC',
            },
            {
                name: 'keeps a missing final newline when the last line stays',
                base: 'a\nb\nc',
                child: 'A\nb\nC',
                line: 0,
                expected: 'A\nb\nc',
            },
            {
                name: 'moves an added final newline',
                base: 'a\nb\nc',
                child: 'A\nb\nc\n',
                line: 2,
                expected: 'a\nb\nc\n',
            },
            {
                name: 'moves a removed final newline',
                base: 'a\nb\nc\n',
                child: 'A\nb\nc',
                line: 2,
                expected: 'a\nb\nc',
            },
            { name: 'moves a part of a new file', base: '', child: 'x\ny', line: 0, expected: 'x\n' },
        ])('$name', async ({ base, child, line, expected }) => {
            const fileName = 'line-endings.txt';
            repo.writeFile(fileName, base);
            repo.new();
            repo.writeFile(fileName, child);

            await squashSelectionIntoParentCommand(ctx, {
                uri: Uri.file(path.join(repo.path, fileName)),
                ranges: [{ startLine: line, endLine: line }],
            });

            expect(repo.getFileContent('@-', fileName)).toBe(expected);
            expect(repo.getFileContent('@', fileName)).toBe(child);
        });
    });
});
