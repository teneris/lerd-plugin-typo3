---
name: lerd-typo3
description: Pull a TYPO3 site's database and fileadmin from one of its servers into lerd, and see which .env values each checkout (main and worktrees) gets.
---

Use `typo3_list` first: it shows the site's environments from `.lerd/typo3.yaml`, the tables a pull leaves out and each checkout's URL, database and .env values.

`typo3_pull` replaces the site's lerd database with the server's, after a `before-typo3-pull` snapshot that `lerd db:restore before-typo3-pull` brings back. Say so before running it, and name the environment when the site has several. In a worktree that shares the main database, a pull replaces the main checkout's data too.

`typo3_files` copies the server's user files (`files:` in the config, `public/fileadmin` by default) into the checkout with rsync. It never deletes and leaves files git tracks alone, so it is safe to run again; it needs rsync 3 here (`brew install rsync` on macOS) and rsync on the server.

`typo3_solr` sets up the Solr cores `.lerd/typo3.yaml` names (solr: cores:) in lerd's Solr service with EXT:solr's configset; it may restart Solr and leaves existing cores alone.

`typo3_doctor` checks the checkout's machine setup: memory_limit, ImageMagick and Ghostscript as the site's PHP runs them, TYPO3's processor_path, the /typo3/ nginx rule and settings.php. Run it first when image processing, PDF previews or the backend URL fail. `fix: true` installs ImageMagick/Ghostscript with Homebrew and changes local files outside the project, so ask before using it.

When SSH fails, ask the user to load their key into the agent (`ssh-add`) and to connect once by hand so the host is in `known_hosts`; never work around host key checks. When the site has no `.lerd/typo3.yaml`, point the user at the plugin's documentation rather than writing server details yourself.
