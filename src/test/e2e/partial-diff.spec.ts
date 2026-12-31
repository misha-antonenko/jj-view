/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { expect, type Locator, type Page } from '@playwright/test';
import { buildGraph, type CommitId, TestRepo } from '../test-repo';
import { clickContextMenuItem, clickScmAction, focusSCM, openScmDiff, SCM_ACTIONS, test } from './e2e-helpers';

const FILE_NAME = 'partial-diff-e2e.txt';
const PARENT_CONTENT = 'line 1\nline 2\nline 3\nline 4\nline 5\n';
const FIRST_CHANGE_CONTENT = 'line 1\nadded 1\nadded 2\nline 2\nline 3\nline 4\nline 5\n';
const FULL_CONTENT = 'line 1\nadded 1\nadded 2\nline 2\nline 3\nline 4 modified\nline 5\n';

test.describe('Partial diff E2E', () => {
    async function buildStack(): Promise<{ repo: TestRepo; ids: Record<string, CommitId> }> {
        const repo = new TestRepo();
        repo.init();
        const ids = await buildGraph(repo, [
            { label: 'grandparent', description: 'grandparent', files: { 'other.txt': 'other' } },
            {
                label: 'parent',
                description: 'parent',
                parents: ['grandparent'],
                files: { [FILE_NAME]: PARENT_CONTENT },
            },
            {
                label: 'current',
                description: 'current',
                parents: ['parent'],
                files: { [FILE_NAME]: FULL_CONTENT },
                isCurrentWorkingCopy: true,
            },
        ]);
        return { repo, ids };
    }

    async function openContextMenu(page: Page, side: 'original' | 'modified', text: string): Promise<Locator> {
        const line = page.locator(`.monaco-diff-editor .editor.${side}`).getByText(text).first();
        await line.click();
        await page.waitForTimeout(1000);
        await line.click({ button: 'right', position: { x: 2, y: 8 } });
        const menu = page.locator('.monaco-menu-container:not(.chat-response-selection-menu)');
        await expect(menu).toBeVisible();
        return menu;
    }

    test('squashes the hunk at the cursor into the parent', async ({ vscode }) => {
        const { repo, ids } = await buildStack();
        const { page } = await vscode.openWorkspace(repo);
        await focusSCM(page);
        await openScmDiff(page, FILE_NAME, /Working Copy/);

        await openContextMenu(page, 'modified', 'added 1');
        await clickContextMenuItem(page, 'Squash Selection into Parent');

        await expect
            .poll(() => repo.getFileContent(ids.parent.changeId, FILE_NAME), { timeout: 15000 })
            .toBe(FIRST_CHANGE_CONTENT);
        expect(repo.getFileContent('@', FILE_NAME)).toBe(FULL_CONTENT);
    });

    test('squashes the hunk at the cursor into a new child', async ({ vscode }) => {
        const { repo } = await buildStack();
        const { page } = await vscode.openWorkspace(repo);
        await focusSCM(page);
        await openScmDiff(page, FILE_NAME, /Working Copy/);

        await openContextMenu(page, 'modified', 'line 4 modified');
        await clickContextMenuItem(page, 'Squash Selection into Child');

        await expect.poll(() => repo.readFile(FILE_NAME), { timeout: 15000 }).toBe(FIRST_CHANGE_CONTENT);
        const [child] = repo.getChildren('@');
        expect(repo.getFileContent(child, FILE_NAME)).toBe(FULL_CONTENT);
    });

    test('absorbs the hunk at the cursor', async ({ vscode }) => {
        const { repo, ids } = await buildStack();
        const { page } = await vscode.openWorkspace(repo);
        await focusSCM(page);
        await openScmDiff(page, FILE_NAME, /Working Copy/);

        await openContextMenu(page, 'modified', 'line 4 modified');
        await clickContextMenuItem(page, 'Absorb Selection');

        await expect
            .poll(() => repo.getFileContent(ids.parent.changeId, FILE_NAME), { timeout: 15000 })
            .toBe(PARENT_CONTENT.replace('line 4', 'line 4 modified'));
        expect(repo.getFileContent('@', FILE_NAME)).toBe(FULL_CONTENT);
    });

    test('offers no action on the parent side', async ({ vscode }) => {
        const { repo } = await buildStack();
        const { page } = await vscode.openWorkspace(repo, { 'diffEditor.useInlineViewWhenSpaceIsLimited': false });
        await focusSCM(page);
        await openScmDiff(page, FILE_NAME, /Working Copy/);

        const menu = await openContextMenu(page, 'original', 'line 4');

        await expect(menu).not.toContainText(/Squash Selection|Absorb Selection/);
    });

    test('offers squash into parent in the command palette', async ({ vscode }) => {
        const { repo, ids } = await buildStack();
        const { page } = await vscode.openWorkspace(repo);
        await focusSCM(page);
        await openScmDiff(page, FILE_NAME, /Working Copy/);
        await page.locator('.monaco-diff-editor .editor.modified').getByText('line 4 modified').first().click();
        await page.waitForTimeout(1000);

        await page.keyboard.press('F1');
        await page.keyboard.type('Squash Selection into Parent');
        await page.locator('.quick-input-list .monaco-list-row').getByText('Squash Selection into Parent').click();

        await expect
            .poll(() => repo.getFileContent(ids.parent.changeId, FILE_NAME), { timeout: 15000 })
            .toBe(PARENT_CONTENT.replace('line 4', 'line 4 modified'));
    });

    test('squashes a hunk of another revision in the multi-file diff', async ({ vscode }) => {
        const { repo, ids } = await buildStack();
        repo.new();
        const { page } = await vscode.openWorkspace(repo);
        await focusSCM(page);
        await clickScmAction(page, /@-1.*current/, SCM_ACTIONS.MultiFileDiff);

        await openContextMenu(page, 'modified', 'line 4 modified');
        await clickContextMenuItem(page, 'Squash Selection into Parent');

        await expect
            .poll(() => repo.getFileContent(ids.parent.changeId, FILE_NAME), { timeout: 15000 })
            .toBe(PARENT_CONTENT.replace('line 4', 'line 4 modified'));
    });
});
