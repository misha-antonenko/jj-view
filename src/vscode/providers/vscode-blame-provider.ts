/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as vscode from 'vscode';
import type { HostConfig } from '../../core/host/host-environment';
import type { JjRepositoryManager } from '../../core/jj-repository-manager';
import type { JjLineAnnotation } from '../../core/jj-schemas';
import { t } from '../../core/l10n';
import { getRelativeTimeString } from '../../core/webview/common/utils/time-utils';
import { toError } from '../../utils/error-utils';
import type { LoggerChannel } from '../../utils/output-channel';

interface FileAnnotations {
    readonly document: vscode.TextDocument;
    readonly version: number;
    readonly lines: Promise<readonly JjLineAnnotation[]>;
}

/**
 * Shows the author, age and summary of the change that introduced the cursor's line,
 * after the end of that line in the active editor.
 *
 * Shows nothing while the document has unsaved edits, when the file is not tracked by a
 * repository, or when `jj-view.showCurrentLineBlame` is off.
 * Never attributes a line whose text differs from the annotated text.
 */
export class VsCodeBlameProvider implements vscode.Disposable {
    private readonly _decorationType = vscode.window.createTextEditorDecorationType({
        after: { color: new vscode.ThemeColor('editorCodeLens.foreground'), margin: '0 0 0 3em' },
    });
    private readonly _disposables: vscode.Disposable[];
    private _annotations: FileAnnotations | undefined;
    private _decoratedEditor: vscode.TextEditor | undefined;
    private _latestUpdate = 0;

    constructor(
        private readonly _repositoryManager: JjRepositoryManager,
        private readonly _config: HostConfig,
        private readonly _logger: LoggerChannel,
    ) {
        this._disposables = [
            this._decorationType,
            vscode.window.onDidChangeActiveTextEditor(() => this.update()),
            vscode.window.onDidChangeTextEditorSelection((e) => this._updateIfActive(e.textEditor.document)),
            vscode.workspace.onDidChangeTextDocument((e) => this._updateIfActive(e.document)),
            vscode.workspace.onDidSaveTextDocument((document) => this._updateIfActive(document)),
        ];
    }

    /**
     * Discards cached annotations and updates the display. Callers must call this when
     * the state of any repository changes.
     */
    async refresh(): Promise<void> {
        this._annotations = undefined;
        await this.update();
    }

    /**
     * Updates the display to match the active editor and the settings.
     */
    async update(): Promise<void> {
        const update = ++this._latestUpdate;
        const editor = vscode.window.activeTextEditor;
        const annotation = editor && (await this._getCurrentLineAnnotation(editor));
        if (update !== this._latestUpdate) {
            return;
        }

        if (this._decoratedEditor !== editor) {
            this._decoratedEditor?.setDecorations(this._decorationType, []);
        }
        this._decoratedEditor = editor;
        editor?.setDecorations(this._decorationType, annotation ? [this._render(editor, annotation)] : []);
    }

    dispose(): void {
        this._latestUpdate++;
        for (const disposable of this._disposables) {
            disposable.dispose();
        }
    }

    private async _updateIfActive(document: vscode.TextDocument): Promise<void> {
        if (vscode.window.activeTextEditor?.document === document) {
            await this.update();
        }
    }

    private async _getCurrentLineAnnotation(editor: vscode.TextEditor): Promise<JjLineAnnotation | undefined> {
        const { document } = editor;
        if (
            document.isDirty ||
            document.uri.scheme !== 'file' ||
            !this._config.get<boolean>('showCurrentLineBlame', true)
        ) {
            return undefined;
        }

        const lines = await this._getAnnotations(document);
        const lineIndex = editor.selection.active.line;
        if (document.isDirty || lineIndex >= document.lineCount) {
            return undefined;
        }
        const annotation = lines.at(lineIndex);
        return annotation?.content === document.lineAt(lineIndex).text ? annotation : undefined;
    }

    private _getAnnotations(document: vscode.TextDocument): Promise<readonly JjLineAnnotation[]> {
        if (this._annotations?.document !== document || this._annotations.version !== document.version) {
            this._annotations = { document, version: document.version, lines: this._fetchAnnotations(document) };
        }
        return this._annotations.lines;
    }

    private async _fetchAnnotations(document: vscode.TextDocument): Promise<readonly JjLineAnnotation[]> {
        const repository = this._repositoryManager.getRepositoryForUri(document.uri);
        if (!repository) {
            return [];
        }
        try {
            return await repository.jj.annotateFile(document.uri.fsPath);
        } catch (error: unknown) {
            this._logger.debug(`[Blame] Cannot annotate ${document.uri.fsPath}: ${toError(error).message}`);
            return [];
        }
    }

    private _render(editor: vscode.TextEditor, annotation: JjLineAnnotation): vscode.DecorationOptions {
        const { end } = editor.document.lineAt(editor.selection.active.line).range;
        const age = getRelativeTimeString(annotation.author_timestamp);
        const summary = annotation.summary || t('(no description)');
        return {
            range: new vscode.Range(end, end),
            renderOptions: { after: { contentText: `${annotation.author_name}, ${age} • ${summary}` } },
        };
    }
}
