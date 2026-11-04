"""Commits the given files, each in its own repo, then records what happened.

Usage: commit_session.py <reason> <session id> <path>...

Run detached at session end. Only the listed paths are committed; anything
else staged in the repo stays staged and uncommitted. The repo's own
pre-commit hooks (gitleaks in the vault) run as usual, and a refusal leaves
the files uncommitted. Nothing is ever pushed. The outcome goes to
~/.claude/auto-commit/log and, as one line, to last.txt for the next session.
"""
import datetime
import os
import subprocess
import sys

reason, session_id, paths = sys.argv[1], sys.argv[2], sys.argv[3:]
home = os.path.join(os.path.expanduser('~'), '.claude', 'auto-commit')
os.makedirs(home, exist_ok=True)
stamp = datetime.datetime.now().strftime('%Y-%m-%d %H:%M')


def git(repo, *args):
    return subprocess.run(['git', '-C', repo, *args], capture_output=True, text=True)


def repo_of(path):
    folder = path if os.path.isdir(path) else os.path.dirname(path)
    while folder and not os.path.isdir(folder):
        folder = os.path.dirname(folder)
    found = subprocess.run(['git', '-C', folder or '/', 'rev-parse', '--show-toplevel'], capture_output=True, text=True)
    return found.stdout.strip() if found.returncode == 0 else None


by_repo = {}
for path in paths:
    repo = repo_of(path)
    if repo:
        by_repo.setdefault(repo, []).append(os.path.relpath(path, repo))

results = []
for repo, rels in by_repo.items():
    name = os.path.basename(repo)
    gitdir = git(repo, 'rev-parse', '--absolute-git-dir').stdout.strip()
    if any(os.path.exists(os.path.join(gitdir, m)) for m in ('MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'index.lock')):
        results.append(f'{name}: skipped, a merge, rebase or other git command was in progress')
        continue
    ignored = set(git(repo, 'check-ignore', '--', *rels).stdout.split('\n'))
    rels = [r for r in rels if r not in ignored]
    # Only paths git can see as changed: a new file, an edit, or a tracked file now gone.
    changed = [r for r in rels if git(repo, 'status', '--porcelain', '--', r).stdout.strip()]
    if not changed:
        continue
    already_staged = set(git(repo, 'diff', '--cached', '--name-only', '--', *changed).stdout.split('\n'))
    git(repo, 'add', '-A', '--', *changed)
    files = '\n'.join(f'- {r}' for r in changed)
    message = (
        f'Session end ({reason}): auto-commit {len(changed)} file{"s" if len(changed) != 1 else ""}\n\n'
        f'{files}\n\nSession {session_id}\n\n'
        'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\n'
    )
    done = git(repo, 'commit', '--only', '-m', message, '--', *changed)
    if done.returncode == 0:
        commit = git(repo, 'rev-parse', '--short', 'HEAD').stdout.strip()
        results.append(f'{name}: committed {len(changed)} file{"s" if len(changed) != 1 else ""} ({commit})')
    else:
        # Leave the files as they were before: unstage only what this script staged.
        staged_here = [r for r in changed if r not in already_staged]
        if staged_here:
            git(repo, 'reset', '-q', '--', *staged_here)
        why = (done.stderr or done.stdout).strip().splitlines()[-1:] or ['unknown reason']
        results.append(f'{name}: NOT committed, {why[0]}')

summary = '; '.join(results) if results else 'nothing to commit'
with open(os.path.join(home, 'log'), 'a') as log:
    log.write(f'{stamp} session {session_id} ({reason}): {summary}\n')
    for repo, rels in by_repo.items():
        for r in rels:
            log.write(f'    {os.path.basename(repo)}/{r}\n')
with open(os.path.join(home, 'last.txt'), 'w') as last:
    last.write(f'{stamp}\t{summary}\n')
