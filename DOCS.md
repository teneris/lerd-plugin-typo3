# TYPO3 for Lerd

Pull a TYPO3 database and fileadmin from your servers, point `.env` at Lerd's database and give every git worktree its own base URL, without a single local value in a tracked file.

## Set up a project

Create `.lerd/typo3.yaml` in the project and commit it. A minimal one:

```yaml
environments:
  staging:
    ssh: deploy@stage.example.com
    path: /var/www/example/current
env:
  DATABASE_HOST: "{{db_host}}"
  DATABASE_PORT: "{{db_port}}"
  DATABASE_NAME: "{{database}}"
  DATABASE_USER: "{{db_user}}"
  DATABASE_PASSWORD: "{{db_password}}"
  TYPO3_BASE_URL: "{{url}}"
```

The keys under `env` are whatever your `additional.php` and site configs read with `getenv()` or `%env(...)%`. Every setting is in the plugin repository's `examples/typo3.yaml`.

Then, in the project:

```bash
lerd typo3:env --restore-settings   # write .env, put back settings.php
lerd typo3:pull                     # pull the default environment
lerd typo3:files                    # copy its fileadmin
```

## Commands

- `lerd typo3:pull [environment]` dumps the server's database, imports it after a `before-typo3-pull` snapshot, writes `.env` and runs `after_pull` (by default `database:updateschema`, `extension:setup` and `cache:flush`) and, with `admin:` in the config, creates a backend admin with `backend:createadmin`, leaving one that exists alone. Its password is `admin.password`, or `TYPO3_LOCAL_ADMIN_PASSWORD` in `.env`, which the plugin fills with a new one the first time. `--no-after` skips all of that. `lerd db:restore before-typo3-pull` undoes a pull. Ctrl+C stops it the same way the tab's **Stop** does.
- `lerd typo3:files [environment]` copies the server's user files into this checkout with rsync: the folders under `files:` (by default `public/fileadmin`), leaving out `exclude_files:` (by default `_processed_/` and `_temp_/`, which TYPO3 makes again). It only goes from the server to you, and deletes nothing, here or there. A folder that is a symlink on the server, like Deployer's `shared/fileadmin`, is followed. Each folder must be ignored by git, and files git tracks inside it anyway (like `fileadmin/.htaccess`) are left as committed. A second run copies only what changed, and one that was stopped goes on where it stopped. Needs rsync 3 here (macOS ships an older one: `brew install rsync`, found in `/opt/homebrew/bin` too) and rsync on the server. Environments can have their own `files:` and `exclude_files:`.
- `lerd typo3:env` writes the `env` values into this checkout's `.env`. `--all` does the main checkout and every worktree. `--restore-settings` puts back `config/system/settings.php` when lerd changed it.
- `lerd typo3:solr` sets up the Solr cores `solr:` names, see [Solr](#solr).
- `lerd typo3:doctor` checks what the checkout needs from this machine, see [Doctor](#doctor). `--fix` fixes what can be fixed here.
- `lerd typo3:list` shows the environments, the excluded tables and each checkout's URL, database and `.env` values (secrets masked).

## The TYPO3 tab

On a TYPO3 site the **TYPO3** tab works on the checkout picked in the dashboard (main or a worktree):

- **Environments**: one card per server with its SSH address and whether it answers, and how a pull would dump there (typo3-console or mysqldump). Click a card to pull from it. The gear opens its details: status, dump method and excluded tables, and a form for name, SSH, port, path, PHP binary, console path and default, with **Test connection** and **Remove**. **Add environment** adds one, and **Edit config** opens the whole `.lerd/typo3.yaml`. Changes are written into that file, keeping its comments; commit it so the team gets them.
- **Database**: pulls the selected environment into this checkout's database, with or without `after_pull`. **Left out** shows the tables whose data the pull skips; **Edit** next to it changes the project's list, or, with **Only for <environment>** ticked, a list for the selected environment alone (unticking it drops that list again). **TYPO3 defaults** fills in the plugin's standard list. Names may use `*`, one per line or separated by commas, and are written into `.lerd/typo3.yaml`. A step list follows it live: connecting over SSH, the snapshot, the download with the megabytes so far, the import, `.env` and each `after_pull` command, each with its time, and the full output folded below. The pull keeps running when you leave the tab, and opening the tab again picks it up. **Stop** ends it: the export on the server is stopped and nothing half-downloaded is imported; stopped during the import, the database is left half imported and the step says so, and the `before-typo3-pull` snapshot brings back what was there.
- **Files**: the same for the folders under `files:`, with **Pull files**, the progress (percent, files checked and copied, megabytes) and **Stop**. **Edit** next to **Left out** changes the folders and what is left out of them. A folder git does not ignore disables the button until it is in `.gitignore`.
- Each checkout also shows whether Vite's dev server is wired up there (see [Vite](#vite)).
- **TYPO3 commands** for the checkout the tab shows, main or worktree: flush caches, warm them up, update the schema, set up extensions, run upgrade wizards and create the admin. They are TYPO3's commands lerd's own quick commands (`lerd run flush` and so on) run for the main checkout, here for a worktree too.
- **Checkouts**: every checkout with its URL, database, the base URL each TYPO3 site gets there and the `.env` values it gets (secrets masked), with warnings when `.env` is missing or not ignored, or `settings.php` was changed. **Write .env for all** does `lerd typo3:env --all`, with the box ticked also `--restore-settings`.
- **Snapshots** of the checkout's database, each with **Restore**.

A project without `.lerd/typo3.yaml` gets a button that opens the example to fill in.

The site's **Commands** menu has **Pull TYPO3 database**, **Pull TYPO3 files** and **Write TYPO3 .env**, and AI assistants get `typo3_list`, `typo3_pull` and `typo3_files`.

## How a pull works

1. If the server has typo3-console, it runs `typo3 database:export -e <table> ...` there, with your excluded tables.
2. Otherwise it boots just TYPO3's configuration on the server (settings.php, additional.php and the `.env` behind it) to read the default connection, and dumps with `mysqldump` or `pg_dump`. The password goes over ssh's input, never on a command line. Excluded tables come down as empty tables.
3. Export and download are one streamed step: the server packs the dump with zstd, pigz or `gzip -1` while it exports, and the tab shows the SQL written and the bytes received so far. A failing export inside that stream fails the step instead of leaving a short dump.
4. The dump goes to the plugin's data folder, is imported into the checkout's Lerd database after a snapshot, and is deleted.

Nothing is written on the server. SSH runs with `BatchMode`, so your key must be loaded in the agent (`ssh-add`) and the host must already be in `known_hosts`: connect once by hand.

## Placeholders

| Placeholder | Main checkout | Worktree `feature-x` |
|---|---|---|
| `{{url}}` | `https://site.test/` | `https://feature-x.site.test/` |
| `{{domain}}` | `site.test` | `feature-x.site.test` |
| `{{scheme}}` | `https` or `http` | same |
| `{{branch}}` | empty | `feature-x` |
| `{{site}}` | the Lerd site name | same |
| `{{database}}` | the site's database | its own when isolated, else the site's |
| `{{db_host}}`, `{{db_port}}` | `127.0.0.1` and the published port with PHP running natively on macOS, else `lerd-<service>` and 3306/5432 | same |
| `{{db_user}}`, `{{db_password}}` | `root`/`lerd` (`postgres`/`lerd`) | same |
| `{{db_service}}` | the Lerd database service | same |
| `{{vite_url}}` | `https://vite.site.test/` | `https://vite.feature-x.site.test/` |
| `{{solr_host}}`, `{{solr_port}}` | where TYPO3 reaches lerd's Solr: `127.0.0.1` and the published port with PHP running natively on macOS, else `lerd-solr` and 8983 | same |
| `{{gfx_path}}` | where TYPO3's `processor_path` should point on this machine: Homebrew's bin (`/opt/homebrew/bin/` or `/usr/local/bin/`) with native PHP, `/usr/bin/` in Lerd's PHP image | same |

`database:` in the config overrides `name`, `host`, `port`, `user` or `password`.

## Worktrees

Lerd serves a worktree on `<branch>.<domain>` and every subdomain of it, but for TYPO3 it neither copies `.env` into it nor rewrites a base URL: its worktree env sync and `env_overrides` work on a dotenv file, and TYPO3's env file in lerd is `settings.php`. Lerd's TYPO3 guide covers the main checkout only, and its `lerd run setup` writes a fixed base into the site configuration. This plugin does, when lerd reports the new worktree: it copies the main `.env` and writes the `env` and `worktree_env` values with the worktree's domain and database. After `lerd worktree add` picked an isolated database, or after renaming a branch, run `lerd typo3:env` in the worktree (or `--all`).

Keep `config/sites/*/config.yaml` unchanged and let it read the URL from `.env`:

```yaml
base: 'https://www.example.com/'
baseVariants:
  - base: '%env(TYPO3_BASE_URL)%'
    condition: 'getenv("TYPO3_BASE_URL")'
```

TYPO3 takes the first variant whose condition holds, and it caches site configurations with `%env()%` already filled in. So when `lerd typo3:env` (or the worktree hook) changes a key a site configuration reads, it runs `typo3 cache:flush` in that checkout, if it has a cache yet.

Every checkout's row in the tab, `lerd typo3:list` and `lerd typo3:env` show which base each site gets there, read from its `config.yaml` and its `.env` the way TYPO3 would: **ok** when it is a domain lerd serves for that checkout, **other checkout** when a worktree still points at the main one (or the other way round), and **wrong** when it lands on the live site or a key is missing. The check understands `getenv()`, `applicationContext` (from `TYPO3_CONTEXT` in `.env`), `==`, `!=`, `and`, `or` and `not`; a condition beyond that is named rather than guessed.


## TYPO3 backend on TYPO3 12

TYPO3 up to 12 has its own backend entry point, `public/typo3/index.php`, which Apache reaches through TYPO3's `.htaccess`. Lerd's nginx hands every path that is not a file to `/index.php`, the frontend, so `/typo3/login` answers 404. Whenever `public/typo3/index.php` exists (the `web-dir` from `composer.json` is respected), `lerd typo3:env`, **Write .env** and a new worktree add this marked block to the checkout's local nginx override (lerd's `custom.d`, never committed) through `lerd nginx edit`:

```nginx
location = /typo3 { absolute_redirect off; return 301 /typo3/$is_args$args; }
location /typo3/ {
    absolute_redirect off;
    try_files $uri /typo3/index.php$is_args$args;
}
```

If the override already has a `location /typo3/` you wrote yourself, the plugin leaves it alone. TYPO3 13 routes the backend through `/index.php` and needs nothing.

## Doctor

`lerd typo3:doctor`, or **Check setup** in the tab, checks a checkout the way the site's own PHP sees it:

| Check | Why |
|---|---|
| PHP runtime | native (PHP on the Mac) or container (Lerd's image) decides most of the rest |
| `memory_limit`, `max_execution_time`, `max_input_vars` | Lerd's PHP has no php.ini of its own, so PHP's defaults (128M, 30, 1000); TYPO3's install tool asks for at least 256M, 240 and 1500. Read from the ini files PHP loads, since the CLI always reports 0 for `max_execution_time` |
| ImageMagick, Ghostscript | Lerd's image ships both in `/usr/bin/`; native PHP needs Homebrew's |
| Ghostscript for ImageMagick | Lerd's native PHP-FPM runs with launchd's PATH (`/usr/bin:/bin:/usr/sbin:/sbin`), so ImageMagick's bare `gs` for PDF and AI is not found, and TYPO3 says "Image generation failed" |
| PDF preview | renders TYPO3's install tool test PDF with that PATH |
| TYPO3 `processor_path` | the folder the project sets (`additional.php` over `settings.php`, a `getenv()` read from `.env`) has `convert` (`gm` for GraphicsMagick) |
| Backend URL `/typo3/` | the nginx rule TYPO3 up to 12 needs |
| Solr cores | with `solr:` in the config, that Solr answers and has every core |
| fileadmin Content-Security-Policy | the header TYPO3's `fileadmin/.htaccess` sends for user uploads, which nginx never reads; the install tool reports "missing Content-Security-Policy for this location" without it |
| `settings.php` | local changes that should not be committed |

`lerd typo3:doctor --fix`, or **Fix setup**, then:

- installs ImageMagick and Ghostscript with Homebrew when native PHP lacks them,
- replaces the bare `gs` in the `delegates.xml` ImageMagick reads (its `CONFIGURE_PATH`, inside Homebrew's Cellar) with Ghostscript's full path, keeping a `.lerd-typo3.bak` beside it. A `brew upgrade imagemagick` brings a fresh file, so run it again after one,
- sets `memory_limit = 512M`, `max_execution_time = 240` and `max_input_vars = 1500`, whichever are too low, in `lerd php:ini shared`, which applies them to every PHP version,
- runs `lerd typo3:solr` when cores are missing,
- adds the `/typo3/` rule and the fileadmin Content-Security-Policy (the same headers as TYPO3's `.htaccess`, the PDF one included) to the local nginx override. `lerd typo3:env` and new worktrees add both too; a `Content-Security-Policy` you set yourself in the override is left alone.

It never changes a committed file. A `processor_path` that points at the wrong folder is the project's to change; the doctor says how. Projects whose `processor_path` is fixed to `/usr/bin/` can read it from the environment instead, which leaves servers as they are:

```php
'processor_path' => getenv('TYPO3_GFX_PROCESSOR_PATH') ?: '/usr/bin/',
'processor_path_lzw' => getenv('TYPO3_GFX_PROCESSOR_PATH') ?: '/usr/bin/',
```

with this under `env:` in `.lerd/typo3.yaml`, right on every machine:

```yaml
  TYPO3_GFX_PROCESSOR_PATH: "{{gfx_path}}"
```

## Solr

Lerd's `solr` service starts with one core named after the site and Solr's `_default` configset, which EXT:solr cannot use. With the cores in `.lerd/typo3.yaml`:

```yaml
solr:
  cores:
    core_de: german/schema.xml       # name: schema inside the configset
    core_swb_de: german/schema.xml
  # service: solr                    # the site's own Solr service by default
  # configset: ext_solr_12_1_0       # the one EXT:solr ships by default
```

`lerd typo3:solr`, or **Set up Solr cores** in the tab, does what DDEV's typo3-solr add-on does, in the service's Solr home (`~/.local/share/lerd/data/solr/data`, lerd mounts it at `/var/solr`):

- copies EXT:solr's configset and `typo3lib/` (the TYPO3 plugin jar) in,
- puts EXT:solr's `solr.xml` in place, which loads that jar and the modules the configset needs, keeping the old one as `solr.xml.lerd-typo3.bak`,
- restarts the service when any of that changed, and
- creates each missing core through Solr's CoreAdmin API with that configset and schema. Cores that exist are left alone, so a second run changes nothing.

The cores belong to the service, so the main checkout and its worktrees share them. Point TYPO3 at them with the placeholders, for example for site configurations reading `%env(SOLR_DE_HOST)%`:

```yaml
env:
  SOLR_SCHEME: "http"
  SOLR_HOST: "{{solr_host}}"
  SOLR_PORT: "{{solr_port}}"
  SOLR_PATH: "/"
  SOLR_DE_CORE: "core_de"
```

After a database pull, index again from the backend (Search → Index Queue) or with the scheduler task.
## Vite

Lerd runs Vite's dev server as a worker on this machine and serves it on the checkout's own domain under `/@lerd-vite/`: HTTPS with the site's certificate, the hot-reload websocket on the same address, a port of its own for every worktree, and the origin, allowed hosts and CORS set by lerd, without touching `vite.config.js`. It does that for any host worker that starts Vite. Lerd's TYPO3 definition has none, so the project declares it in `.lerd.yaml` and commits it:

```yaml
workers:
  - vite              # starts with the site; every worktree gets its own
custom_workers:
  vite:
    label: Vite
    command: npm run dev   # the package.json script that runs vite
    restart: on-failure
    host: true
    per_worktree: true
    replaces_build: true
    check:
      file: node_modules/vite
```

TYPO3's `vite_asset_collector` builds its URLs from the dev server's host alone and drops any path, so it cannot reach `/@lerd-vite/` directly. With `vite: true` in `.lerd/typo3.yaml` the plugin gives every checkout `vite.<its domain>` instead, the way DDEV's vite sidecar does: a rule in the checkout's local nginx override (lerd's `custom.d`, never committed) maps that subdomain onto lerd's prefix. The plugin adds it through `lerd nginx edit`, so lerd checks it with `nginx -t`, keeps a backup and reloads; only the marked block is touched. `lerd typo3:env`, **Write .env** and a new worktree add it.

```yaml
vite: true            # or {subdomain: assets}
env:
  TYPO3_VITE_DEV_SERVER: "{{vite_url}}"   # read as devServerUri in additional.php
  TYPO3_CONTEXT: "Development"            # useDevServer: auto needs a Development context
```

With a Development context TYPO3 always asks the dev server, so start the worker (`lerd start` does, with `vite` under `workers:`); without it lerd answers with a 502 that says so. The tab shows per checkout **vite → https://vite.… ready**, or what is missing: the worker, the `.env` value, the context or the nginx rule.

`vite-plugin-typo3` allows `.ddev.site` only; lerd's own settings for the dev server allow the site's domains and their subdomains on top, and its `vite-plugin-auto-origin` reads the `X-Forwarded-Proto` lerd sends, so assets are asked for over HTTPS.

Without `vite: true`, `TYPO3_VITE_DEV_SERVER: "{{url}}@lerd-vite/"` works too, once `vite_asset_collector` keeps the path: [examples/patches/vite-asset-collector-devserver-base-path.patch](examples/patches/vite-asset-collector-devserver-base-path.patch) does that for 1.16.

## Nothing local in a commit

- `.env` is only written when git ignores it and does not track it.
- Lerd's TYPO3 wiring writes its connection into the tracked `config/system/settings.php`. The plugin warns about that, and `--restore-settings` puts git's version back, but only when lerd's `.before_lerd` backup equals the committed file, so no change of yours is lost. Your `.env` then carries the connection; that needs an `additional.php` that reads it, like the one in the example. `lerd env` or `lerd setup` may write the file again; run `lerd typo3:env --restore-settings` afterwards.
