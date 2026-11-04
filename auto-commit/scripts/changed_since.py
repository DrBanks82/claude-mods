"""Prints, one per line, the paths in the current git repo changed since a time.

Usage: changed_since.py <epoch seconds>

A line is "M <abs path>" for a file modified or created at or after that time,
or "D <abs path>" for a file the working tree no longer has (the caller decides
which deletions are new). Outside a git repo it prints nothing.
"""
import os
import subprocess
import sys

since = float(sys.argv[1])
top = subprocess.run(['git', 'rev-parse', '--show-toplevel'], capture_output=True, text=True)
if top.returncode != 0:
    sys.exit(0)
root = top.stdout.strip()
status = subprocess.run(
    ['git', '-C', root, 'status', '--porcelain=v1', '-z', '--untracked-files=all'],
    capture_output=True,
    text=True,
)
fields = status.stdout.split('\0')
i = 0
while i < len(fields):
    entry = fields[i]
    i += 1
    if len(entry) < 4:
        continue
    code, rel = entry[:2], entry[3:]
    if 'R' in code or 'C' in code:
        i += 1  # the old name of a rename follows; the new name is what changed
    path = os.path.join(root, rel)
    if not os.path.lexists(path):
        print('D', path)
    elif os.lstat(path).st_mtime >= since:
        print('M', path)
