# Partial diff actions

Move a part of a revision's diff to another revision from the diff editor: squash into parent, squash into child, absorb.

`X` is the revision on the right side of the diff. A _change block_ is a maximal run of adjacent changed lines.

## Constraint

VS Code reserves the buttons between the two sides of a diff (`diffEditor/gutter/*`) for extensions that may use proposed APIs. Extensions with proposed APIs should not be on the Marketplace. The actions therefore use stable menus only.

## Actions

| Command | Destination |
| --- | --- |
| `jj-view.squashSelectionIntoParent` (exists) | `X-` |
| `jj-view.squashSelectionIntoChild` | The only child of `X`; the child that the user picks if there are several; a new child without a description if there is none |
| `jj-view.absorbSelection` | The mutable ancestors that last changed the lines; the rest stays in `X` |

`jj-view.squashHunkIntoParent` (exists), `jj-view.squashHunkIntoChild` and `jj-view.absorbHunk` do the same for the hunk in the change popup of a normal editor.

What moves:

- In a change block with added lines only, the selected lines.
- In any other change block, the whole block if the selection touches it.
- With an empty selection, the whole change block at the cursor.
- If this covers every change of the file, the change of the file as a whole, so that deleting the file moves as a deletion.
- If this covers nothing, the action fails with a message and changes nothing.

Creating a new child is one `jj` operation and leaves `X` in place, even if `X` becomes empty.

## Where the actions appear

- The context menu of the right side of a diff, and the command palette while that side is active.
- The change popup: buttons for squash into parent, squash into child, absorb.

An action is offered only if `X`, the revision of the active editor, allows it. The commands reject the left side of a diff, because its line numbers belong to the parent.

The standalone web app gets the corrected behaviour of squash into parent, without the new actions.

## Commits

- [x] `partial-diff-plan`: this document
- [x] `fix-squash-selection`: offer squash into parent according to `X`, on the right side only; move deletions, line endings and a missing final newline correctly; move the whole change block at the cursor; show it in the command palette
- [x] `squash-selection-into-child`
- [x] `absorb-selection`: needs `jj` 0.44
- [ ] `change-popup-actions`: the remaining buttons in the change popup
- [ ] `partial-diff-docs`: README and changelog; remove this document
