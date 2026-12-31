/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { absorbCommand, absorbSelectionCommand, formatAbsorbSummary } from '../../core/commands/absorb';
import type { JjRepository } from '../../core/jj-repository';
import { JjService, NO_OP_LOGGER } from '../../core/jj-service';
import { createDiffUris, Uri } from '../../core/uri-utils';
import { FakeCommandContext } from '../fake-host-environment';
import { buildGraph, type CommitId, TestRepo } from '../test-repo';
import { createMock } from '../test-utils';

describe('absorbCommand', () => {
    let jj: JjService;
    let repo: TestRepo | undefined;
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
        vi.restoreAllMocks();
        await repo?.dispose();
        repo = undefined;
    });

    it('should absorb working copy changes and notify with summary', async () => {
        const fileName = 'file.txt';
        const testRepo = repo;
        if (!testRepo) {
            throw new Error('TestRepo not initialized');
        }
        const ids = await buildGraph(testRepo, [
            { label: 'parent', description: 'parent', files: { [fileName]: 'line1\nline2\n' } },
            {
                label: 'child',
                parents: ['parent'],
                description: 'child',
                files: { [fileName]: 'line1\nline2 modified\n' },
                isCurrentWorkingCopy: true,
            },
        ]);

        const showInfoSpy = vi.spyOn(ctx.host.ui, 'showInformation');
        await absorbCommand(ctx, {});

        expect(mockJjRepo.refresh).toHaveBeenCalledTimes(1);
        expect(mockJjRepo.refresh).toHaveBeenCalledWith({ reason: 'after absorb' });

        const parentContent = testRepo.getFileContent('@-', fileName);
        expect(parentContent).toBe('line1\nline2 modified\n');

        expect(showInfoSpy).toHaveBeenCalledTimes(1);
        const message = showInfoSpy.mock.calls[0]?.[0];
        expect(message).toContain('Absorbed changes into');
        expect(message).toContain(ids.parent.changeId.slice(0, 8));
    });

    it('should absorb from specific revision', async () => {
        const fileName = 'rev-absorb.txt';
        const testRepo = repo;
        if (!testRepo) {
            throw new Error('TestRepo not initialized');
        }
        const ids = await buildGraph(testRepo, [
            { label: 'root', description: 'root', files: { [fileName]: 'base\n' } },
            {
                label: 'A',
                parents: ['root'],
                description: 'A',
                files: { [fileName]: 'base\nlineA\n' },
            },
            {
                label: 'B',
                parents: ['A'],
                description: 'B',
                files: { [fileName]: 'base\nlineA modified\n' },
                isCurrentWorkingCopy: true,
            },
        ]);

        const showInfoSpy = vi.spyOn(ctx.host.ui, 'showInformation');
        const commitBId = ids.B.commitId;
        await absorbCommand(ctx, { fromRevision: commitBId });

        expect(mockJjRepo.refresh).toHaveBeenCalledTimes(1);
        expect(mockJjRepo.refresh).toHaveBeenCalledWith({ reason: 'after absorb' });

        const contentA = testRepo.getFileContent(ids.A.changeId, fileName);
        expect(contentA).toBe('base\nlineA modified\n');

        expect(showInfoSpy).toHaveBeenCalledTimes(1);
        const message = showInfoSpy.mock.calls[0]?.[0];
        expect(message).toContain('Absorbed changes into');
        expect(message).toContain(ids.A.changeId.slice(0, 8));
    });

    it('should report when nothing could be absorbed', async () => {
        const testRepo = repo;
        if (!testRepo) {
            throw new Error('TestRepo not initialized');
        }
        await buildGraph(testRepo, [
            { label: 'parent', description: 'parent', files: { 'a.txt': 'hello\n' } },
            {
                label: 'child',
                parents: ['parent'],
                description: 'child',
                files: { 'new-only.txt': 'brand new file\n' },
                isCurrentWorkingCopy: true,
            },
        ]);

        const showInfoSpy = vi.spyOn(ctx.host.ui, 'showInformation');
        await absorbCommand(ctx, {});

        expect(mockJjRepo.refresh).toHaveBeenCalledTimes(1);
        expect(showInfoSpy).toHaveBeenCalledTimes(1);
        expect(showInfoSpy.mock.calls[0]?.[0]).toBe('Nothing changed.');
    });

    it('should not block on unresolved showInformation promise', async () => {
        const testRepo = repo;
        if (!testRepo) {
            throw new Error('TestRepo not initialized');
        }
        await buildGraph(testRepo, [
            { label: 'parent', description: 'parent', files: { 'a.txt': 'line1\n' } },
            {
                label: 'child',
                parents: ['parent'],
                description: 'child',
                files: { 'a.txt': 'line1 modified\n' },
                isCurrentWorkingCopy: true,
            },
        ]);

        const showInfoSpy = vi.spyOn(ctx.host.ui, 'showInformation').mockReturnValue(new Promise(() => {}));
        await absorbCommand(ctx, {});

        expect(showInfoSpy).toHaveBeenCalledTimes(1);
        expect(mockJjRepo.refresh).toHaveBeenCalledTimes(1);
    });

    it('formatAbsorbSummary falls back and normalizes whitespace and line breaks', () => {
        expect(formatAbsorbSummary({ stdout: '', stderr: '' })).toBe('Absorb completed.');
        expect(formatAbsorbSummary({ stdout: '   \r\n\t  ', stderr: '  \n ' })).toBe('Absorb completed.');
        expect(formatAbsorbSummary({ stdout: '  Nothing changed. \n', stderr: '' })).toBe('Nothing changed.');
        expect(
            formatAbsorbSummary({
                stdout: '',
                stderr: 'Absorbed changes into 1 revision:\r\n  abc123 parent\r\n\r\nRebased 1 descendant commits.\r\n',
            }),
        ).toBe('Absorbed changes into 1 revision: abc123 parent; Rebased 1 descendant commits.');
        expect(
            formatAbsorbSummary({
                stdout: 'Nothing changed.',
                stderr: 'Warning: example notice',
            }),
        ).toBe('Warning: example notice; Nothing changed.');
    });
});

describe('absorbSelectionCommand', () => {
    const fileName = 'file.txt';
    let repo: TestRepo;
    let ctx: FakeCommandContext;
    let ids: Record<string, CommitId>;

    beforeEach(async () => {
        repo = new TestRepo();
        repo.init();
        ids = await buildGraph(repo, [
            { label: 'base', description: 'base', files: { [fileName]: '1\n2\n3\n4\n5\n' } },
            { label: 'first', description: 'first', parents: ['base'], files: { [fileName]: 'A\n2\n3\n4\n5\n' } },
            { label: 'last', description: 'last', parents: ['first'], files: { [fileName]: 'A\n2\n3\n4\nB\n' } },
            { label: 'top', description: 'top', parents: ['last'], files: { [fileName]: 'AA\n2\n3\n4\nBB\nnew\n' } },
        ]);
        repo.config('revset-aliases."immutable_heads()"', `commit_id("${ids.base.commitId}")`);
        repo.edit(ids.top.changeId);
        ctx = new FakeCommandContext(
            createMock<JjRepository>({
                jj: new JjService(repo.path, NO_OP_LOGGER),
                refresh: vi.fn().mockResolvedValue(undefined),
            }),
        );
    });

    afterEach(async () => {
        await repo.dispose();
    });

    it.each([
        { name: 'the working copy', getUri: () => Uri.file(path.join(repo.path, fileName)) },
        {
            name: 'another revision',
            getUri: () => {
                repo.new();
                return createDiffUris({ path: fileName, status: 'modified' }, ids.top.changeId, repo.path).rightUri;
            },
        },
    ])('moves the selected hunk of $name into the ancestor that changed its lines', async ({ getUri }) => {
        await absorbSelectionCommand(ctx, { uri: getUri(), ranges: [{ startLine: 0, endLine: 0 }] });

        expect(repo.getFileContent(ids.first.changeId, fileName)).toBe('AA\n2\n3\n4\n5\n');
        expect(repo.getFileContent(ids.last.changeId, fileName)).toBe('AA\n2\n3\n4\nB\n');
        expect(repo.getFileContent(ids.top.changeId, fileName)).toBe('AA\n2\n3\n4\nBB\nnew\n');
        expect(ctx.host.ui.infoMessages).toEqual([expect.stringContaining('Absorbed changes into')]);
    });

    it('tells the user when jj finds no ancestor for the selection', async () => {
        repo.writeFile(fileName, 'A\n2\nthree\n4\nB\n');

        await absorbSelectionCommand(ctx, {
            uri: Uri.file(path.join(repo.path, fileName)),
            ranges: [{ startLine: 2, endLine: 2 }],
        });

        expect(repo.getDiff('@', { git: true })).toContain('+three');
        expect(ctx.host.ui.infoMessages).toEqual(['Nothing changed.']);
    });
});
