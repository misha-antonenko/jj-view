/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
    squashHunkIntoParentCommand,
    squashSelectionIntoChildCommand,
    squashSelectionIntoParentCommand,
} from '../../core/commands/squash-selection';
import type { JjRepository } from '../../core/jj-repository';
import { JjService, NO_OP_LOGGER } from '../../core/jj-service';
import { createDiffUris, Uri } from '../../core/uri-utils';
import { FakeCommandContext } from '../fake-host-environment';
import { ScopedSymlink, ScopedTempDir } from '../scoped-helpers';
import { buildGraph, type CommitId, TestRepo } from '../test-repo';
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

    describe('squashSelectionIntoChildCommand', () => {
        const fileName = 'file.txt';
        const parentContent = '1\n2\n3\n4\n5\n';
        const sourceContent = 'one\n2\n3\n4\nfive\n';
        const contentWithoutFirstChange = '1\n2\n3\n4\nfive\n';
        const firstLine = [{ startLine: 0, endLine: 0 }];

        async function buildSource(childLabels: string[]): Promise<Record<string, CommitId>> {
            const ids = await buildGraph(repo, [
                { label: 'parent', description: 'parent', files: { [fileName]: parentContent } },
                {
                    label: 'source',
                    description: 'source',
                    parents: ['parent'],
                    files: { [fileName]: sourceContent },
                },
                ...childLabels.map((label) => ({
                    label,
                    description: label,
                    parents: ['source'],
                    files: { [`${label}.txt`]: label },
                })),
            ]);
            repo.edit(ids.source.changeId);
            return ids;
        }

        test('moves the selection of the working copy into the only child', async () => {
            const ids = await buildSource(['child']);

            await squashSelectionIntoChildCommand(ctx, {
                uri: Uri.file(path.join(repo.path, fileName)),
                ranges: firstLine,
            });

            expect(repo.readFile(fileName)).toBe(contentWithoutFirstChange);
            expect(repo.getFileContent(ids.child.changeId, fileName)).toBe(sourceContent);
            expect(repo.getDescription(ids.child.changeId).trim()).toBe('child');
        });

        test('moves the selection of another revision into its child', async () => {
            const ids = await buildSource(['child']);
            repo.edit(ids.child.changeId);
            const { rightUri } = createDiffUris({ path: fileName, status: 'modified' }, ids.source.changeId, repo.path);

            await squashSelectionIntoChildCommand(ctx, { uri: rightUri, ranges: firstLine });

            expect(repo.getFileContent(ids.source.changeId, fileName)).toBe(contentWithoutFirstChange);
            expect(repo.readFile(fileName)).toBe(sourceContent);
        });

        test('moves the selection into the picked child', async () => {
            const ids = await buildSource(['first', 'second']);
            ctx.host.ui.setNextRevisionPromptResponse(ids.second.changeId);

            await squashSelectionIntoChildCommand(ctx, {
                uri: Uri.file(path.join(repo.path, fileName)),
                ranges: firstLine,
            });

            expect(repo.getFileContent(ids.second.changeId, fileName)).toBe(sourceContent);
            expect(repo.getFileContent(ids.first.changeId, fileName)).toBe(contentWithoutFirstChange);
        });

        test('changes nothing if no child is picked', async () => {
            await buildSource(['first', 'second']);
            ctx.host.ui.setNextRevisionPromptResponse(undefined);

            await squashSelectionIntoChildCommand(ctx, {
                uri: Uri.file(path.join(repo.path, fileName)),
                ranges: firstLine,
            });

            expect(repo.readFile(fileName)).toBe(sourceContent);
        });

        test.each([
            { name: 'a part', ranges: firstLine, remaining: contentWithoutFirstChange },
            { name: 'everything', ranges: [{ startLine: 0, endLine: 4 }], remaining: parentContent },
        ])('moves $name into a new child', async ({ ranges, remaining }) => {
            const ids = await buildSource([]);
            await squashSelectionIntoChildCommand(ctx, { uri: Uri.file(path.join(repo.path, fileName)), ranges });

            expect(repo.getWorkingCopyId()).toBe(repo.getChangeId(ids.source.changeId));
            expect(repo.getDescription(ids.source.changeId).trim()).toBe('source');
            expect(repo.readFile(fileName)).toBe(remaining);
            const [child, ...others] = repo.getChildren('@');
            expect(others).toEqual([]);
            expect(repo.getFileContent(child, fileName)).toBe(sourceContent);
            expect(repo.getDescription(child).trim()).toBe('');
        });

        test('moves the deletion of a file into a new child without a conflict', async () => {
            await buildSource([]);
            repo.new();
            repo.deleteFile(fileName);
            repo.snapshot();
            const { rightUri } = createDiffUris({ path: fileName, status: 'deleted' }, '@', repo.path);

            await squashSelectionIntoChildCommand(ctx, {
                uri: rightUri,
                ranges: [{ startLine: 0, endLine: 0, isCursor: true }],
            });

            expect(repo.readFile(fileName)).toBe(sourceContent);
            const [child] = repo.getChildren('@');
            expect(repo.listFiles(child)).toEqual([]);
        });
    });

    describe('moving a part of a file', () => {
        const baseLines = Array.from({ length: 20 }, (_, index) => `line ${index}`);
        const toContent = (lines: string[]) => `${lines.join('\n')}\n`;
        const withFirst = baseLines.with(1, 'first');
        const withLast = baseLines.with(18, 'last');
        const withBoth = withFirst.with(18, 'last');
        const firstChange = [{ startLine: 1, endLine: 1 }];

        test.each([
            0, 1, 2,
        ])('separates adjacent added lines from %i children without a conflict', async (childCount) => {
            repo.writeFile('file.txt', 'a\nb\n');
            repo.new();
            repo.writeFile('file.txt', 'a\nadded 1\nadded 2\nb\n');
            const source = repo.getChangeId('@');
            const children = Array.from({ length: childCount }, (_, index) => {
                repo.new([source], `child ${index}`);
                repo.writeFile('file.txt', `a\nadded 1\nadded 2\nb ${index}\n`);
                const changeId = repo.getChangeId('@');
                repo.new([], `descendant of ${index}`);
                return changeId;
            });
            repo.edit(source);
            ctx.host.ui.setNextRevisionPromptResponse(children[0]);

            await squashSelectionIntoChildCommand(ctx, {
                uri: Uri.file(path.join(repo.path, 'file.txt')),
                ranges: firstChange,
            });

            expect(repo.readFile('file.txt')).toBe('a\nadded 2\nb\n');
            const [target = repo.getChildren('@')[0]] = children;
            const expected = `a\nadded 1\nadded 2\nb${childCount > 0 ? ' 0' : ''}\n`;
            for (const revision of [target, ...repo.getChildren(target)]) {
                expect(repo.getFileContent(revision, 'file.txt')).toBe(expected);
            }
            expect(repo.getLog('conflicts()', 'change_id')).toBe('');
        });

        describe.each([
            {
                name: 'parent',
                command: squashSelectionIntoParentCommand,
                remainder: withBoth,
                target: '@-',
                moved: withFirst,
            },
            {
                name: 'child',
                command: squashSelectionIntoChildCommand,
                remainder: withLast,
                target: '@+',
                moved: withBoth,
            },
        ])('into the $name', ({ command, remainder, target, moved }) => {
            test('follows a renamed file', async () => {
                repo.writeFile('old.txt', toContent(baseLines));
                repo.new();
                repo.moveFile('old.txt', 'new.txt');
                repo.writeFile('new.txt', toContent(withBoth));

                await command(ctx, { uri: Uri.file(path.join(repo.path, 'new.txt')), ranges: firstChange });

                expect(repo.readFile('new.txt')).toBe(toContent(remainder));
                expect(repo.getFileContent(target, 'new.txt')).toBe(toContent(moved));
                expect(repo.listFiles(target)).toEqual(['new.txt']);
                expect(repo.listFiles('@')).toEqual(['new.txt']);
            });

            test('refuses a part of a file in another encoding', async () => {
                const encode = (lines: string[]) => Buffer.from(toContent(['caf\xe9', ...lines.slice(1)]), 'latin1');
                repo.writeBinaryFile('latin1.txt', encode(baseLines));
                repo.new();
                repo.writeBinaryFile('latin1.txt', encode(withBoth));
                const filePath = path.join(repo.path, 'latin1.txt');

                await command(ctx, { uri: Uri.file(filePath), ranges: firstChange });

                expect(ctx.host.ui.errorMessages).toEqual([expect.stringContaining('not UTF-8')]);
                expect(fs.readFileSync(filePath).equals(encode(withBoth))).toBe(true);
                expect(repo.getFileContent('@-', 'latin1.txt')).not.toContain('first');
            });

            test.skipIf(process.platform === 'win32')('keeps the executable bit', async () => {
                repo.writeFile('run.sh', toContent(baseLines));
                fs.chmodSync(path.join(repo.path, 'run.sh'), 0o755);
                repo.new();
                repo.writeFile('run.sh', toContent(withBoth));

                await command(ctx, { uri: Uri.file(path.join(repo.path, 'run.sh')), ranges: firstChange });

                expect(repo.getFileContent(target, 'run.sh')).toBe(toContent(moved));
                expect(repo.getDiff('@', { git: true })).not.toContain('mode');
                expect(fs.statSync(path.join(repo.path, 'run.sh')).mode & 0o100).toBe(0o100);
            });
        });

        test.skipIf(process.platform === 'win32')('moves a changed symlink as a whole', async () => {
            const link = path.join(repo.path, 'link');
            fs.symlinkSync('old-target', link);
            repo.new();
            fs.unlinkSync(link);
            fs.symlinkSync('new-target', link);

            await squashSelectionIntoParentCommand(ctx, {
                uri: Uri.file(link),
                ranges: [{ startLine: 0, endLine: 0, isCursor: true }],
            });

            expect(repo.getDiffSummary('@')).toBe('');
            expect(repo.getDiff('@-', { git: true })).toContain('new file mode 120000');
        });
    });
});
