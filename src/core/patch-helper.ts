/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import parse from 'parse-diff';

export interface SelectionRange {
    startLine: number;
    endLine: number;
    /** True for an empty selection, which selects the whole run of adjacent changed lines that it touches. */
    isCursor?: boolean;
}

/**
 * Parses a git-style diff output into a list of hunks (chunks).
 */
export function parseDiff(diffOutput: string): parse.Chunk[] {
    const files = parse(diffOutput);
    if (files.length === 0) {
        return [];
    }
    return files[0].chunks;
}

/**
 * Returns whether parts of the diff of a file can be selected by line. Changes of symlinks, binary files,
 * modes, names and empty files cannot.
 */
export function hasSelectableLines(diffOutput: string): boolean {
    const [header] = diffOutput.split(/^@@ /m, 1);
    return header !== diffOutput && !/^(?:(?:new|old|new file|deleted file) mode|index \S+) 120000$/m.test(header);
}

interface TerminatedChange {
    readonly type: parse.Change['type'];
    readonly line: string;
}

function splitIntoTerminatedLines(content: string): string[] {
    return content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function isNoNewlineMarker(change: parse.Change | undefined): boolean {
    return change?.content.startsWith('\\') ?? false;
}

/**
 * Returns the changes of a hunk with their lines as they are in the file, including the line terminator.
 */
function parseTerminatedChanges({ changes }: parse.Chunk): TerminatedChange[] {
    return changes.flatMap((change, index) =>
        isNoNewlineMarker(change)
            ? []
            : [
                  {
                      type: change.type,
                      line: change.content.slice(1) + (isNoNewlineMarker(changes[index + 1]) ? '' : '\n'),
                  },
              ],
    );
}

/**
 * Applies selected lines (additions/deletions) from a diff to the base content.
 * Use a reconstruction strategy: Rebuild the file by iterating through the Base content
 * and choosing whether to keep the Base content or switch to the New content based on selections.
 *
 * @param baseContent The content of the file at the Base revision (Original).
 * @param diffOutput The raw output from `jj diff --git`.
 * @param selections The user's selections in the Editor (0-indexed line numbers in the 'new' side).
 * @param options.inverse If true, applies changes that are NOT selected.
 */
export function applySelectedLines(
    baseContent: string,
    diffOutput: string,
    selections: readonly SelectionRange[],
    options: { inverse?: boolean } = {},
): string {
    const files = parse(diffOutput);
    if (files.length === 0) {
        return baseContent;
    }

    const file = files[0];
    const baseLines = splitIntoTerminatedLines(baseContent);

    const resultLines: string[] = [];
    let baseLineIdx = 0; // 0-indexed current line in Base
    const takeBaseLine = (): string => {
        const line = baseLines.at(baseLineIdx);
        if (line === undefined) {
            throw new Error(`The diff refers to line ${baseLineIdx + 1} of ${baseLines.length} in the base content`);
        }
        baseLineIdx++;
        return line;
    };

    for (const chunk of file.chunks) {
        // 1. Copy unchanged lines BEFORE this hunk (Context from Base)
        while (baseLineIdx < chunk.oldStart - 1) {
            resultLines.push(takeBaseLine());
        }

        // 2. Process the Hunk
        const changes = parseTerminatedChanges(chunk);
        let hunkNewLineIndex = Math.max(chunk.newStart, 1); // 1-indexed in New File; Git reports 0 if it is empty

        for (let i = 0; i < changes.length; ) {
            const startChange = changes[i];

            if (startChange.type === 'normal') {
                // Context line inside hunk. Always keep from Base.
                resultLines.push(takeBaseLine());
                hunkNewLineIndex++;
                i++;
            } else {
                // Start of a Change Block
                let j = i;
                while (j < changes.length && changes[j].type !== 'normal') {
                    j++;
                }
                const block = changes.slice(i, j);
                const adds = block.filter((c) => c.type === 'add');
                const dels = block.filter((c) => c.type === 'del');

                // If it's a PURE ADDITION block, treat each line individually to allow fine-grained selection.
                if (dels.length === 0 && adds.length > 0) {
                    const blockStartLine = hunkNewLineIndex - 1;
                    const blockEndLine = blockStartLine + adds.length - 1;
                    const isBlockAtCursor = selections.some(
                        (s) => s.isCursor && s.startLine >= blockStartLine && s.startLine <= blockEndLine,
                    );
                    for (const add of adds) {
                        const changeNewLineIdx = hunkNewLineIndex;
                        const isSelected =
                            isBlockAtCursor ||
                            selections.some(
                                (s) => changeNewLineIdx - 1 >= s.startLine && changeNewLineIdx - 1 <= s.endLine,
                            );
                        const shouldApply = options.inverse ? !isSelected : isSelected;

                        if (shouldApply) {
                            resultLines.push(add.line);
                        }
                        hunkNewLineIndex++; // Advance new line index for every add
                    }
                }
                // If it contains deletions (Replacement or Pure Deletion), keep it ATOMIC for correctness.
                // This aligns with "Shared Index" model where replacement parts share the same location.
                else {
                    const blockStartIdx = hunkNewLineIndex;
                    const blockEndIdx = hunkNewLineIndex + Math.max(0, adds.length - 1);

                    const isSelected = selections.some((s) => {
                        const selStart = s.startLine + 1;
                        const selEnd = s.endLine + 1;
                        return Math.max(blockStartIdx, selStart) <= Math.min(blockEndIdx, selEnd);
                    });

                    const shouldApplyNew = options.inverse ? !isSelected : isSelected;

                    if (shouldApplyNew) {
                        // Apply NEW (Additions)
                        baseLineIdx += dels.length; // Skip Old lines
                        for (const add of adds) {
                            resultLines.push(add.line);
                        }
                    } else {
                        // Keep OLD (Deletions' existing content)
                        for (let k = 0; k < dels.length; k++) {
                            resultLines.push(takeBaseLine());
                        }
                    }

                    hunkNewLineIndex += adds.length;
                }

                i = j;
            }
        }
    }

    // 3. Copy remaining lines from Base
    while (baseLineIdx < baseLines.length) {
        resultLines.push(baseLines[baseLineIdx++]);
    }

    return resultLines.join('');
}
