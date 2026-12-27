# Connect the GitHub Pull Requests extension to jj

## Goal

Pull request support in jj repositories on par with the GitHub Pull Requests extension
(`GitHub.vscode-pull-request-github`): list, checkout, description page, comments, reviews, checks, merging.

## Approach

The GitHub extension does all pull request work. It reads the repository through a Git provider and accepts
providers from other extensions through its exported `registerGitProvider`. JJ View registers one that is backed by jj.

```
GitHub Pull Requests extension
        | registerGitProvider
JJ View Git provider ---- HEAD, bookmarks, working copy ---> jj
        `---------------- objects, diffs, configuration ---> Git object store of the jj repository
```

Rejected alternatives: rebuilding the features in JJ View (tens of thousands of lines to write and keep current);
extending only JJ View's review comments (no parity).

## How jj maps to Git

| Git | jj |
|---|---|
| `HEAD` | the nearest bookmarked ancestor of `@`, `@` included |
| `HEAD` branch name | that bookmark; the tracked one, then the first by name, if there are several |
| detached `HEAD` | `@-`, if no ancestor is bookmarked or several unrelated ones are nearest |
| uncommitted changes | the difference between `HEAD` and `@` |
| `checkout <branch>` | `jj new <bookmark>`; the current change stays intact |
| `checkout <file>`, `clean` | restore the files in `@` from `HEAD`; `jj undo` brings them back |
| `fetch` | `jj git fetch` of that branch, then the changes above `HEAD` are rebased onto its bookmark if that moved |
| `pull` | `fetch` of the upstream, then the bookmark advances; diverged bookmarks are an error |
| `push` | `jj git push` of that bookmark; a different name on the remote is an error |
| `branch -d` | `jj bookmark forget`, which is local; `jj bookmark delete` would delete the remote branch on the next push |
| upstream | the pushed bookmark of the same name, else `branch.<name>.remote` and `.merge` |

A pull request with several commits is therefore not active while `@` is one of its earlier commits.

If several bookmarks are on the nearest commit, the one checked out last through the GitHub extension is `HEAD`.
This is not remembered across window reloads.

## Decisions by the user

- Checkout creates a change with `jj new` on the pull request's bookmark.
- Only actions started by the user fetch. The GitHub extension's background check calls `fetch(remote, branch)` with the
  upstream of `HEAD` in its short form; that call does nothing. Creating a pull request makes the same call for the
  current branch, so the count of unpushed commits is relative to the last fetch.

## Conditions

- The built-in Git extension takes precedence for a folder that it opens. In colocated repositories JJ View provides
  the repository only if `git.enabled` is `false`.
- An operation without a safe jj equivalent fails with an error that names it. It never falls back to a Git command that
  changes the working copy or bookmarks.

## Status

- [x] Prototype: the pull request of `@` is active and a review comment can be posted
  - [x] Provider with read operations
  - [x] The GitHub extension 0.132.2 accepts the provider and looks up the pull request of the bookmark (signed out)
  - [x] Live check against GitHub with versions 0.132.2 and 0.188.0; the comment was posted with 0.132.2
- [x] Checkout, fetch, pull, push, branch creation and deletion
- [x] Images in diffs, commit log, branch lists
- [ ] Avoid showing the same comments twice: document `jj-view.codeForge.enableComments`
- [ ] README: setup and limitations

## Limitations

- `commit`, `merge`, `rebase`, `apply` and `blame` stay unsupported, so the GitHub extension cannot commit, update a
  branch with conflicts locally, or apply suggestions from the description page.
- A fork's branch is checked out as a bookmark with another name (`pr/<owner>/<number>`). jj cannot push it back.

## Limitations of the GitHub extension

In a fork it looks for the pull request of a branch only in the parent repository. A pull request inside the fork becomes
active only through `branch.<name>.github-pr-owner-number`, which the extension writes when it checks the pull request out.
