# Personal blog site code for Artful.One

Based largely on [Simon Willison's Blog](https://github.com/simonw/simonwillisonblog)

## Development

This project uses [Nix](https://nixos.org/) to manage the development environment. To get started, make sure you have Nix installed with flakes enabled.

Then, to enter the development shell, run:

```bash
nix develop
```

This will provide you with a shell that has Python, Node.js, bun, and all the project dependencies available.

To preview an article photo and check its AVIF variants and PNG fallback without production access, see [Disposable staging for article photos](docs/local-photo-staging.md).

### Test database

`uv run pytest` uses in-memory SQLite, independent of the site's `DATABASE_URL`.
To test with the configured database backend, run `uv run pytest --ds=config.settings`.
On PostgreSQL, Django needs permission to create a separate test database or
access to an existing `test_<database>` that it can reuse.

### Running the tests offline

From the repository root, prepare both uv environments while online:

```bash
export UV_PYTHON=3.13
uv sync --locked
uv sync --locked --script bin/sketchy
```

`bin/sketchy` is a standalone uv script. Syncing the Django project does not
prepare its dependencies. Keep the same Python selection and uv cache
(`UV_CACHE_DIR`, if set) when running the tests. If you clear the cache, repeat
the setup before going offline.

```bash
UV_OFFLINE=1 uv run --locked pytest test_sketchy_cli.py
UV_OFFLINE=1 uv run --locked pytest  # Full suite
```

The CLI tests invoke the real executable and use a local HTTP server. They do
not need a live site or a Sketchy token.

## Deployment

The default `Dockerfile` targets Single Server. It runs `bin/singleserver-entrypoint.sh`, expects persistent public media at `/storage/media` and private temporary sketch media at `/storage/sketchy-media`, and serves Gunicorn on `PORT` (default `8001`). See `docs/singleserver-deployment.md`.

Fly.io deployments use `fly.toml`, which selects `Dockerfile.flyio` and stores SQLite, static output, public media, private temporary sketch media, filedrop files, and backups on the `/data` volume. See `docs/flyio-deployment.md`.

For the one-time production database transition from SQLite to PostgreSQL, see `docs/postgresql-production-transition.md`.

Both deployment targets use the exact `/health/` path for health checks. The first Django middleware returns `text/plain` `ok\n` before normal host routing, redirects, auth, or URL resolution.

## Contact Form

The site contact form saves submissions and sends email through Mailgun when configured.

Set these environment variables for deployments that use the contact page:

- `MAILGUN_API_KEY`
- `MAILGUN_DOMAIN`
- `MAILGUN_API_URL` (defaults to `https://api.mailgun.net/v3`)
- `MAILGUN_FROM_EMAIL`
- `CONTACT_EMAIL`
