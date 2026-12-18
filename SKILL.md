---
name: lerd-typo3
description: Pull a TYPO3 site's database from one of its servers into lerd, and see which .env values each checkout (main and worktrees) gets.
---

Use `typo3_list` first: it shows the site's environments from `.lerd/typo3.yaml`, the tables a pull leaves out and each checkout's URL, database and .env values.

`typo3_pull` replaces the site's lerd database with the server's, after a `before-typo3-pull` snapshot that `lerd db:restore before-typo3-pull` brings back. Say so before running it, and name the environment when the site has several. In a worktree that shares the main database, a pull replaces the main checkout's data too.

When SSH fails, ask the user to load their key into the agent (`ssh-add`) and to connect once by hand so the host is in `known_hosts`; never work around host key checks. When the site has no `.lerd/typo3.yaml`, point the user at the plugin's documentation rather than writing server details yourself.
