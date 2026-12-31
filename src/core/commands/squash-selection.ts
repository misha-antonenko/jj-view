/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CommandContext } from '../host/command-context';
import { showJjError } from '../host/ui-helpers';
import { t } from '../l10n';
import type { SelectionRange } from '../patch-helper';
import { getFsPathFromUri, getRevisionFromUri, isParentSideUri, type Uri } from '../uri-utils';

export interface SelectionPayload {
    uri?: Uri;
    ranges?: SelectionRange[];
    revision?: string;
}

interface SelectionMove {
    errorPrefix: string;
    refreshReason: string;
    move: (filePath: string, ranges: SelectionRange[], revision: string) => Promise<void>;
}

async function moveSelection(
    ctx: CommandContext,
    payload: SelectionPayload | undefined,
    { errorPrefix, refreshReason, move }: SelectionMove,
): Promise<void> {
    const uri = payload?.uri;
    const ranges = payload?.ranges;
    if (!uri || !ranges || ranges.length === 0) {
        return;
    }

    const revision = payload?.revision || getRevisionFromUri(uri) || '@';

    try {
        if (isParentSideUri(uri)) {
            throw new Error(t('Select the changes on the right side of the diff.'));
        }
        await ctx.host.documents.saveIfDirty(uri);
        await move(getFsPathFromUri(uri), ranges, revision);
    } catch (e: unknown) {
        await showJjError(ctx.host.ui, e, errorPrefix, ctx.repo.jj, ctx.log);
    } finally {
        await ctx.repo.refresh({ reason: refreshReason });
    }
}

export async function squashHunkIntoParentCommand(ctx: CommandContext, payload?: SelectionPayload): Promise<void> {
    await moveSelection(ctx, payload, {
        errorPrefix: t('Failed to squash hunk'),
        refreshReason: 'after squash hunk into parent',
        move: (filePath, ranges, revision) => ctx.repo.jj.squashSelectionIntoParent(filePath, ranges, revision),
    });
}

export async function squashSelectionIntoParentCommand(ctx: CommandContext, payload?: SelectionPayload): Promise<void> {
    await moveSelection(ctx, payload, {
        errorPrefix: t('Failed to squash selection'),
        refreshReason: 'after squash selection into parent',
        move: (filePath, ranges, revision) => ctx.repo.jj.squashSelectionIntoParent(filePath, ranges, revision),
    });
}
