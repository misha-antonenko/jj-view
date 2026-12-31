/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createVscodeMock, setActiveTextEditor } from './vscode-mock';

vi.mock('vscode', () => createVscodeMock());

import type * as vscode from 'vscode';
import { CodeForgeRegistry } from '../core/code-forge-registry';
import { JjContextKey } from '../core/jj-context-keys';
import { JjRepositoryManager } from '../core/jj-repository-manager';
import { createDiffUris, Uri } from '../core/uri-utils';
import { VsCodeEditorRevisionContext } from '../vscode/providers/vscode-editor-revision-context';
import { FakeHostEnvironment } from './fake-host-environment';
import { buildGraph, type CommitId, TestRepo } from './test-repo';
import { createMock, createMockLogOutputChannel } from './test-utils';

const FILE_NAME = 'file.txt';

describe('VsCodeEditorRevisionContext', () => {
    let repo: TestRepo;
    let repositoryManager: JjRepositoryManager;
    let revisionContext: VsCodeEditorRevisionContext;
    let ids: Record<string, CommitId>;
    let contextKeys: Map<string, unknown>;

    beforeEach(async () => {
        repo = new TestRepo();
        repo.init();
        ids = await buildGraph(repo, [
            { label: 'trunk', description: 'trunk', files: { [FILE_NAME]: '1\n' } },
            { label: 'bottom', description: 'bottom', parents: ['trunk'], files: { [FILE_NAME]: '2\n' } },
            { label: 'top', description: 'top', parents: ['bottom'], files: { [FILE_NAME]: '3\n' } },
            { label: 'merge', description: 'merge', parents: ['bottom', 'trunk'], files: { [FILE_NAME]: '4\n' } },
        ]);
        repo.config('revset-aliases."immutable_heads()"', `commit_id("${ids.trunk.commitId}")`);
        repo.edit(ids.top.changeId);

        const host = new FakeHostEnvironment();
        host.workspace.addFolder(Uri.file(repo.path));
        contextKeys = new Map();
        vi.spyOn(host.commands, 'setContextKey').mockImplementation(async (key, value) => {
            contextKeys.set(key, value);
        });
        const logger = createMockLogOutputChannel();
        repositoryManager = new JjRepositoryManager(new CodeForgeRegistry(), logger, host);
        await repositoryManager.maybeRegisterRepositoryContainingUri(Uri.file(repo.path));
        revisionContext = new VsCodeEditorRevisionContext(repositoryManager, host.commands, logger);
    });

    afterEach(async () => {
        setActiveTextEditor(undefined);
        revisionContext.dispose();
        await repositoryManager.dispose();
    });

    function openEditor(uri: Uri): void {
        setActiveTextEditor(createMock<vscode.TextEditor>({ document: createMock<vscode.TextDocument>({ uri }) }));
    }

    function getDiffUris(label: string): { leftUri: Uri; rightUri: Uri } {
        return createDiffUris({ path: FILE_NAME, status: 'modified' }, ids[label].changeId, repo.path);
    }

    test.each([
        { label: 'trunk', isMutable: false, isParentMutable: false, allowsAbsorb: false },
        { label: 'bottom', isMutable: true, isParentMutable: false, allowsAbsorb: false },
        { label: 'top', isMutable: true, isParentMutable: true, allowsAbsorb: true },
        { label: 'merge', isMutable: true, isParentMutable: false, allowsAbsorb: true },
    ])('describes the diffed revision $label', async ({ label, isMutable, isParentMutable, allowsAbsorb }) => {
        openEditor(getDiffUris(label).rightUri);

        await revisionContext.update();

        expect(contextKeys.get(JjContextKey.EditorParentMutable)).toBe(isParentMutable);
        expect(contextKeys.get(JjContextKey.EditorRevisionMutable)).toBe(isMutable);
        expect(contextKeys.get(JjContextKey.EditorAllowAbsorb)).toBe(allowsAbsorb);
    });

    test('describes the working copy for a file on disk', async () => {
        openEditor(Uri.file(path.join(repo.path, FILE_NAME)));
        await revisionContext.update();
        expect(contextKeys.get(JjContextKey.EditorParentMutable)).toBe(true);

        repo.edit(ids.bottom.changeId);
        await revisionContext.update();
        expect(contextKeys.get(JjContextKey.EditorParentMutable)).toBe(false);
    });

    test.each([
        { name: 'outside of a repository', getUri: () => Uri.file('/nonexistent/file.txt') },
        { name: 'on the parent side of a diff', getUri: () => getDiffUris('top').leftUri },
    ])('allows nothing $name', async ({ getUri }) => {
        openEditor(getUri());

        await revisionContext.update();

        expect(contextKeys.get(JjContextKey.EditorParentMutable)).toBe(false);
        expect(contextKeys.get(JjContextKey.EditorRevisionMutable)).toBe(false);
        expect(contextKeys.get(JjContextKey.EditorAllowAbsorb)).toBe(false);
    });
});
