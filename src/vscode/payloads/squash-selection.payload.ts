/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type * as vscode from 'vscode';
import { isLineChangeArray } from '../../core/commands/command-utils';
import type { SelectionPayload } from '../../core/commands/squash-selection';
import type { Uri } from '../../core/uri-utils';

export function createHunkPayload(args: unknown[]): SelectionPayload {
    const uri = args[0] as Uri | undefined;
    const changes = args[1];
    const index = args[2] as number | undefined;

    if (
        !uri ||
        !changes ||
        !isLineChangeArray(changes) ||
        index === undefined ||
        index < 0 ||
        index >= changes.length
    ) {
        return {};
    }

    const change = changes[index];
    const isDeletion = change.modifiedEndLineNumber < change.modifiedStartLineNumber;

    let startLine: number;
    let endLine: number;

    if (isDeletion) {
        startLine = change.modifiedStartLineNumber - 1;
        endLine = change.modifiedStartLineNumber;
    } else {
        startLine = change.modifiedStartLineNumber - 1;
        endLine = change.modifiedEndLineNumber - 1;
    }

    return { uri, ranges: [{ startLine, endLine }] };
}

function endsBeforeLine({ start, end }: vscode.Selection): boolean {
    return end.character === 0 && end.line > start.line;
}

export function createSelectionPayload(editor?: vscode.TextEditor): SelectionPayload {
    if (!editor) {
        return {};
    }
    const uri = editor.document.uri;
    const ranges = editor.selections.map((s) => ({
        startLine: s.start.line,
        endLine: endsBeforeLine(s) ? s.end.line - 1 : s.end.line,
        isCursor: s.isEmpty,
    }));
    return { uri, ranges };
}

/**
 * Saves the document of the editor, then returns its selection. Saving may run formatters that move the
 * selected lines. Returns an empty payload if the document cannot be saved.
 */
export async function saveAndCreateSelectionPayload(editor?: vscode.TextEditor): Promise<SelectionPayload> {
    if (editor?.document.isDirty && !(await editor.document.save())) {
        return {};
    }
    return createSelectionPayload(editor);
}
