/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createVscodeMock, setActiveTextEditor } from './vscode-mock';

vi.mock('vscode', () => createVscodeMock());

import * as vscode from 'vscode';
import { CodeForgeRegistry } from '../core/code-forge-registry';
import { JjRepositoryManager } from '../core/jj-repository-manager';
import { Uri } from '../core/uri-utils';
import { VsCodeBlameProvider } from '../vscode/providers/vscode-blame-provider';
import { FakeHostEnvironment } from './fake-host-environment';
import { TestRepo } from './test-repo';
import { accessPrivate, createMock, createMockLogOutputChannel } from './test-utils';

const TRACKED_CONTENT = 'first\nsecond\n';

describe('VsCodeBlameProvider', () => {
    let repo: TestRepo;
    let host: FakeHostEnvironment;
    let repositoryManager: JjRepositoryManager;
    let provider: VsCodeBlameProvider;

    beforeEach(async () => {
        repo = new TestRepo();
        repo.init();
        repo.describe('add first');
        repo.writeFile('file.txt', 'first\n');
        repo.new([], 'add second');
        repo.writeFile('file.txt', TRACKED_CONTENT);

        host = new FakeHostEnvironment();
        host.workspace.addFolder(Uri.file(repo.path));
        const logger = createMockLogOutputChannel();
        repositoryManager = new JjRepositoryManager(new CodeForgeRegistry(), logger, host);
        const repository = await repositoryManager.maybeRegisterRepositoryContainingUri(Uri.file(repo.path));
        await repository?.jj.status();
        provider = new VsCodeBlameProvider(repositoryManager, host.config, logger);
    });

    afterEach(async () => {
        setActiveTextEditor(undefined);
        provider.dispose();
        await repositoryManager.dispose();
    });

    function openEditor(options: { fileName?: string; content?: string; line?: number; isDirty?: boolean } = {}) {
        const { fileName = 'file.txt', content = TRACKED_CONTENT, line = 0, isDirty = false } = options;
        const lines = content.split('\n');
        const editor = createMock<vscode.TextEditor>({
            document: createMock<vscode.TextDocument>({
                uri: Uri.file(path.join(repo.path, fileName)),
                version: 1,
                isDirty,
                lineCount: lines.length,
                lineAt: (index: number | vscode.Position) => {
                    const lineIndex = typeof index === 'number' ? index : index.line;
                    return createMock<vscode.TextLine>({
                        text: lines[lineIndex],
                        range: new vscode.Range(lineIndex, 0, lineIndex, lines[lineIndex].length),
                    });
                },
            }),
            selection: new vscode.Selection(line, 0, line, 0),
            setDecorations: vi.fn(),
        });
        setActiveTextEditor(editor);
        return editor;
    }

    function getShownBlame(editor: vscode.TextEditor) {
        const [, decorations] = vi.mocked(editor.setDecorations).mock.lastCall ?? [];
        return (decorations ?? []).map((decoration) => {
            if (!('range' in decoration)) {
                throw new Error('Expected decoration options');
            }
            return { position: decoration.range.end, text: decoration.renderOptions?.after?.contentText };
        });
    }

    test.each([
        [0, 'first'.length, 'add first'],
        [1, 'second'.length, 'add second'],
    ])('shows the change that introduced line %i at its end', async (line, character, summary) => {
        const editor = openEditor({ line });

        await provider.update();

        expect(getShownBlame(editor)).toEqual([
            {
                position: new vscode.Position(line, character),
                text: expect.stringMatching(new RegExp(`^.+, .+ • ${summary}$`)),
            },
        ]);
    });

    test.each([
        ['the document has unsaved edits', { isDirty: true }],
        ['the text differs from the annotated text', { content: 'other\nsecond\n' }],
        ['the cursor is after the last newline', { line: 2 }],
        ['the file is not tracked', { fileName: 'untracked.txt' }],
    ])('shows nothing when %s', async (_, options) => {
        const editor = openEditor(options);

        await provider.update();

        expect(getShownBlame(editor)).toEqual([]);
    });

    test('shows nothing when the setting is off', async () => {
        host.config.set('showCurrentLineBlame', false);
        const editor = openEditor();

        await provider.update();

        expect(getShownBlame(editor)).toEqual([]);
    });

    test('follows the cursor', async () => {
        const editor = openEditor({ line: 0 });
        await provider.update();
        editor.selection = new vscode.Selection(1, 0, 1, 0);

        const emitters = accessPrivate<Record<string, vscode.EventEmitter<unknown>>>(vscode, '_emitters');
        emitters.onDidChangeTextEditorSelection.fire({ textEditor: editor });

        await vi.waitFor(() =>
            expect(getShownBlame(editor)).toEqual([
                { position: new vscode.Position(1, 'second'.length), text: expect.stringContaining('add second') },
            ]),
        );
    });

    test('clears the previous editor when the active editor changes', async () => {
        const previous = openEditor();
        await provider.update();
        expect(getShownBlame(previous)).toHaveLength(1);
        const current = openEditor({ line: 1 });

        await provider.update();

        expect(getShownBlame(previous)).toEqual([]);
        expect(getShownBlame(current)).toHaveLength(1);
    });

    test('shows new descriptions after a refresh', async () => {
        const editor = openEditor({ line: 1 });
        await provider.update();
        repo.describe('renamed');

        await provider.refresh();

        expect(getShownBlame(editor)).toEqual([
            { position: new vscode.Position(1, 'second'.length), text: expect.stringContaining('renamed') },
        ]);
    });
});
