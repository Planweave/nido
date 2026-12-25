import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

const git = (repo: string, ...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' })

/**
 * An agent edits a separate checkout of the last commit, never the user's folder. It is
 * detached, so no branch exists until the user approves the result.
 */
export function createWorktree(repo: string, directory: string) {
  git(repo, 'worktree', 'add', '--detach', directory, 'HEAD')
}

/** A copy keeps its Git data in the original project, so an agent needs to read it there. */
export function gitDirectory(directory: string) {
  return resolve(directory, git(directory, 'rev-parse', '--git-common-dir').toString().trim())
}

/** Discards everything in the copy, including changes nobody has saved. */
export function removeWorktree(repo: string, directory: string) {
  git(repo, 'worktree', 'remove', '--force', directory)
}
