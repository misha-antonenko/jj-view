/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { TestRepo } from '../test-repo';
import { test } from './e2e-helpers';

function getInlineTexts(page: Page): Promise<string> {
    return page
        .locator('.editor-instance .monaco-editor .view-lines span')
        .evaluateAll((spans) => spans.map((span) => getComputedStyle(span, '::after').content).join('\n'));
}

test('shows blame for the current line and updates it after a save', async ({ vscode }) => {
    const repo = new TestRepo();
    try {
        repo.init();
        repo.describe('add alpha');
        repo.writeFile('demo.txt', 'alpha\n');
        repo.new([], 'add beta');
        repo.writeFile('demo.txt', 'alpha\nbeta\n');
        const { page } = await vscode.openWorkspace(repo);
        await vscode.openFileInEditor(path.join(repo.path, 'demo.txt'));

        await expect.poll(() => getInlineTexts(page)).toContain('• add alpha');

        await vscode.evaluate((vsc) => {
            const editor = vsc.window.activeTextEditor;
            if (!editor) {
                throw new Error('Expected active text editor');
            }
            editor.selection = new vsc.Selection(1, 0, 1, 0);
        });
        await expect.poll(() => getInlineTexts(page)).toContain('• add beta');
        expect(await getInlineTexts(page)).not.toContain('• add alpha');

        await vscode.evaluate(async (vsc) => {
            await vsc.window.activeTextEditor?.edit((edit) => edit.insert(new vsc.Position(0, 0), 'new '));
        });
        await expect.poll(() => getInlineTexts(page)).not.toContain('•');

        await vscode.evaluate(async (vsc) => {
            const editor = vsc.window.activeTextEditor;
            await editor?.document.save();
            if (editor) {
                editor.selection = new vsc.Selection(0, 0, 0, 0);
            }
        });
        await expect.poll(() => getInlineTexts(page)).toContain('• add beta');
        await page.screenshot({ path: test.info().outputPath('blame.png') });
    } finally {
        await repo.dispose();
    }
});
