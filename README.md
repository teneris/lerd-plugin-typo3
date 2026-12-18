# TYPO3 for Lerd

> A [Lerd](https://lerd.sh) plugin for TYPO3 projects: pull a server's
> database without its cache tables and its fileadmin, point `.env` at Lerd's database, and give
> every git worktree its own base URL, without a local value in a tracked file.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Lerd 2.0+](https://img.shields.io/badge/lerd-2.0%2B-ff2d20)](https://lerd.sh)

What DDEV does with `ddev pull` and a provider file, for Lerd and TYPO3: the servers live in a committed `.lerd/typo3.yaml`, and one command brings a fresh database down, another its fileadmin.

## Install

```bash
git clone https://github.com/teneris/lerd-plugin-typo3
lerd plugin install ./lerd-plugin-typo3
```

To update, `git pull`, `lerd plugin remove typo3` (keeps its data) and install again.

## Use

Put a `.lerd/typo3.yaml` in the project, see [examples/typo3.yaml](examples/typo3.yaml), then:

```bash
lerd typo3:env --restore-settings   # .env points at Lerd, settings.php back to git's version
lerd typo3:pull staging             # dump, snapshot, import, updateschema, extension:setup, cache:flush, admin
lerd typo3:files staging            # fileadmin, nothing deleted, committed files left alone
lerd typo3:list                     # environments and each checkout's .env values
```

Every TYPO3 site gets a **TYPO3** tab in the dashboard: environments as cards with their connection status and a detail view to edit them, a database pull and a fileadmin pull from the one you pick with their steps shown live, see each checkout's URL, database and `.env` values, write `.env` for all checkouts, and restore a snapshot. The site's **Commands** menu gets **Pull TYPO3 database**, **Pull TYPO3 files** and **Write TYPO3 .env**, and AI assistants get `typo3_list`, `typo3_pull` and `typo3_files` through Lerd's MCP server. The full instructions are in [DOCS.md](DOCS.md), the plugin's Documentation tab in the dashboard.

## What it adds to Lerd

- Commands `typo3:pull`, `typo3:files`, `typo3:env`, `typo3:solr`, `typo3:doctor`, `typo3:list`
- A **TYPO3** site tab, shown on sites whose framework is TYPO3, with API endpoints behind it (`state`, `check`, `run`, loopback only, and `live`, a terminal endpoint the tab reads the pull's progress from)
- Site commands **Pull TYPO3 database**, **Pull TYPO3 files** and **Write TYPO3 .env**
- A `worktree.added` hook that writes the new worktree's `.env`
- MCP tools `typo3_list`, `typo3_pull`, `typo3_files`, `typo3_solr` and `typo3_doctor`, with a skill

## What it does

- Streams the dump: the server exports, packs it with zstd, pigz or `gzip -1` (whatever it has) and sends it while it runs, and it is unpacked here on arrival. ssh's own slower compression stays off.
- Dumps with typo3-console's `database:export -e …` when the server has it, else reads TYPO3's merged configuration on the server and dumps with `mysqldump` (excluded tables as structure only) or `pg_dump`.
- Takes a `before-typo3-pull` snapshot and imports with `lerd db:import --fresh`, so `lerd db:restore before-typo3-pull` undoes it. Swaps MariaDB collations MySQL refuses when the site uses Lerd's MySQL.
- On TYPO3 up to 12, sends `/typo3/` to the backend's own entry point (`typo3/index.php`) through the same local nginx override, so the backend login works under Lerd's nginx as it did with TYPO3's `.htaccess`.
- With `vite: true`, serves the Vite dev server lerd runs as a worker on `vite.<checkout domain>` through a local nginx rule (lerd's own override, never committed), so TYPO3's `vite_asset_collector` reaches it in every worktree without a patch, and shows per checkout whether it is wired up.
- Copies the `files:` folders with rsync, one way, without `--delete`, leaving out `_processed_/` and `_temp_/` and every file git tracks, and only into folders git ignores.
- `typo3:solr` sets up EXT:solr's cores in lerd's Solr service as DDEV's typo3-solr add-on does: the extension's configset, `solr.xml` and plugin jar, then the cores the config names, through Solr's CoreAdmin API.
- `typo3:doctor` checks memory_limit, max_execution_time, max_input_vars, ImageMagick and Ghostscript as the site's PHP runs them (native PHP on a Mac included), TYPO3's processor_path, the `/typo3/` rule, fileadmin's Content-Security-Policy and settings.php; `--fix` installs what is missing with Homebrew, points ImageMagick at Ghostscript's full path, raises the PHP limits and adds the nginx rules.
- Writes the configured keys into `.env` of the main checkout and of each worktree, with the checkout's own domain, URL and database. A worktree without `.env` gets a copy of the main one first.
- Refuses to write `.env` unless git ignores it, and puts back the tracked `config/system/settings.php` lerd changed, only when asked and only when lerd's backup equals the committed file.

## What it reads, changes and sends

- **Reads**: `.lerd/typo3.yaml` and `.env` in the project, git's status of `.env` and the settings file, and the site list and services from Lerd's API. On the server it runs `typo3 list`, then either `typo3 database:export` or a short PHP script that loads TYPO3's configuration and prints only the default connection's driver, host, port, database, user, password and socket, plus `SHOW TABLES` and `mysqldump`; for files, `command -v rsync`, a check that the folders exist, and rsync sending them. Nothing is written on the server.
- **Changes**: `.lerd/typo3.yaml` when you edit environments or the config in the tab; the checkout's Lerd database (after a snapshot, or a snapshot you restore from the tab), its `.env`, with `--restore-settings` its tracked settings file back to the committed version, a temporary dump in the plugin's data folder that is deleted after the import, the `files:` folders a files pull copies into, with `typo3:solr` Solr's home in lerd's data folder (configset, `typo3lib/`, `solr.xml` with a backup, new cores), with `typo3:doctor --fix` Homebrew's ImageMagick and Ghostscript, the `delegates.xml` ImageMagick reads (backup beside it) and the PHP limits in `lerd php:ini shared`, and marked blocks in each checkout's local nginx override, through `lerd nginx edit`: on TYPO3 up to 12 one that sends `/typo3/` to the backend entry point, one that sends fileadmin's Content-Security-Policy, with `vite: true` one for the Vite subdomain.
- **Sends**: nothing, except the SSH connections to the servers you list. The database password from the server reaches the dump on ssh's input, never a command line, and is not stored.

## Requirements

- Lerd 2.0 or newer, and Node, which Lerd installs
- `ssh` and `git` on this machine, and rsync 3 for files (`brew install rsync` on macOS), a key in the agent, the servers in `known_hosts`
- On the server: rsync for files, PHP, and typo3-console or `mysqldump`/`mariadb-dump` (`pg_dump` for PostgreSQL)

## Development

```bash
node --test test/*.test.js
lerd plugin install .
```

## License

MIT. `ui/lerd.js` is Lerd's plugin boilerplate, MIT, Copyright (c) 2026 George Dumitrescu.
