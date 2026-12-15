# Disposable staging for article photos

Use the existing Django admin and article template to check a new PNG and its
responsive AVIFs before any publication. This is a loopback-only preview, not
a production deployment. Use synthetic article data (as below) or copy only
public article text. Do not restore a database backup, copy existing media, or
use production credentials.

## Start with empty storage

From the repository root, open a dedicated Bash shell (`bash`). Run the blocks
below in that shell. You need `uv`, Python 3.13 (which `uv` can install), `curl`,
and Chromium or Chrome. The initial dependency install may download public
packages and Git dependencies.

```bash
set -e
stage=$(mktemp -d "${TMPDIR:-/tmp}/artful-photo-stage.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT

stage_uv() {
  env -i PATH="$PATH" HOME="$HOME" \
    UV_PROJECT_ENVIRONMENT="$stage/venv" UV_NO_ENV_FILE=1 \
    PYTHON_DOTENV_DISABLED=1 PYTHONDONTWRITEBYTECODE=1 \
    DJANGO_SECRET=disposable-photo-stage STAGING=1 DJANGO_DEBUG=0 \
    ALLOWED_HOSTS=127.0.0.1 DATABASE_URL="sqlite:///$stage/staging.sqlite3" \
    MEDIA_ROOT="$stage/media" STATIC_ROOT="$stage/static" \
    SKETCHY_MEDIA_ROOT="$stage/sketchy" FILEDROP_BASE_DIR="$stage/filedrop" \
    PICTURES_LOG_LEVEL=WARNING BLOG_LOG_LEVEL=WARNING \
    "$@"
}

stage_uv uv sync --locked --python 3.13
stage_uv uv run --no-sync manage.py migrate --noinput
stage_uv uv run --no-sync manage.py collectstatic --noinput
stage_uv uv run --no-sync manage.py createsuperuser --username staging-admin --email staging@example.invalid
```

Set a throwaway password when prompted. Use `stage_uv` for every management
command in this shell: it drops inherited app settings, disables `.env` loading,
and keeps the database, media, and collected assets under the disposable folder.
`STAGING=1` changes robots.txt; the loopback bind, not robots.txt, limits access.

## Upload and attach a photo

Create one synthetic article and a square test PNG. To check actual replacement
art, select that PNG instead of the test PNG in the admin upload below.

```bash
stage_uv uv run --no-sync manage.py shell <<'PY'
from datetime import datetime, timezone
from pathlib import Path
import os

from django.urls import reverse
from PIL import Image, ImageDraw, features
from blog.models import Entry

assert features.check("avif"), "Pillow must support AVIF"
image = Image.new("RGB", (1200, 1200), "#e3eee7")
draw = ImageDraw.Draw(image)
for left, fill in zip((150, 475, 800), ("#082f2b", "#b5d336", "#082f2b")):
    draw.rectangle((left, 400, left + 250, 800), fill=fill)
png = Path(os.environ["MEDIA_ROOT"]).parent / "staging-menu.png"
image.save(png)

entry = Entry.objects.create(
    title="Local staging: weekly menu photo check",
    slug="staging-weekly-menu",
    created=datetime(2026, 5, 13, 12, tzinfo=timezone.utc),
    picture_size=400,
    body=(
        "This synthetic article checks image placement and text flow on a weekly menu page. "
        "It does not use a production database or any existing media.\n\n"
        "Plan the week's meals, shop for the missing ingredients, and prep before cooking."
    ),
)
edit_url = reverse("admin:blog_entry_change", args=[entry.pk])
print(f"PNG: {png}\nAdmin edit: {edit_url}\nArticle: {entry.get_absolute_url()}")
PY

stage_uv uv run --no-sync manage.py runserver 127.0.0.1:8013 --noreload
```

If port 8013 is busy, choose another loopback port and use it in the URLs below.
From another terminal, `curl --noproxy '*' -fsS http://127.0.0.1:8013/health/`
should print `ok`.

1. Sign in to the [local Photo admin](http://127.0.0.1:8013/admin/blog/photo/add/)
   with the throwaway account. Create a **new** Photo with a new PNG filename.
   Set **Title** to meaningful alt text (for the test PNG, `Three blocks
   representing plan, shop and prep`). Choose the PNG in **Image** and save.
   Leave Width and Height at their defaults on the add form; the upload populates
   them. Django generates the variants on save without a separate worker.
2. Open the printed **Admin edit** path on the same local origin. Find the new
   **Photo** by its title, leave **Picture size** at `400`, and save only this entry.
3. Open the printed **Article** path in a private browser window, signed out of
   Django. For the sample it is `/2026/May/13/staging-weekly-menu/`. Check that the
   photo appears above or beside the body text.

## Verify what the browser gets

In a second terminal at the repository root, enter the directory containing the
printed PNG. This check fetches the anonymous article, then fetches and fully
decodes every candidate advertised by its `<picture>`. It refuses redirects and
off-origin images. Use the printed article path and your chosen port in the URL.

```bash
printf 'Disposable staging directory: '
IFS= read -r stage
UV_PROJECT_ENVIRONMENT="$stage/venv" UV_NO_ENV_FILE=1 uv run --no-sync python - \
  http://127.0.0.1:8013/2026/May/13/staging-weekly-menu/ <<'PY'
from io import BytesIO
import sys
from urllib.parse import urljoin, urlsplit

from bs4 import BeautifulSoup
from PIL import Image
import requests

url = sys.argv[1]
origin = urlsplit(url)
assert origin.scheme == "http" and origin.hostname == "127.0.0.1", "Use the local staging URL"
with requests.Session() as session:
    session.trust_env = False
    page = session.get(url, allow_redirects=False, timeout=10)
    assert page.status_code == 200, page.status_code
    picture = BeautifulSoup(page.content, "html.parser").select_one(".entry-photo picture")
    assert picture is not None, "No photo attached to the article"
    img = picture.img
    assert img.get("alt") and int(img["width"]) > 0 and int(img["height"]) > 0
    candidates = {img["src"]: "image/png"}
    for tag in picture.select("[srcset]"):
        for item in tag["srcset"].split(","):
            candidates[item.split()[0]] = tag.get("type", "image/png")
    assert "image/avif" in candidates.values(), "No AVIF candidates"
    for path, mime in candidates.items():
        target = urljoin(url, path)
        assert urlsplit(target)[:2] == origin[:2], target
        res = session.get(target, allow_redirects=False, timeout=10)
        assert res.status_code == 200, (path, res.status_code)
        assert res.headers["Content-Type"].split(";")[0] == mime, path
        with Image.open(BytesIO(res.content)) as photo:
            photo.load()
            assert photo.format == mime.split("/")[1].upper(), path
            print(f"200 {mime} {photo.width}x{photo.height} {path}")
PY
```

For a replacement, also check that neither the previous PNG nor its AVIF paths
appear in the article HTML. This does not require repairing the retired URLs.

In Chrome DevTools, disable cache in the Network panel. Use the device toolbar
to test a wide viewport (such as 1440 px) and a narrow one (such as 390 px), each
at 1× and 2× device pixel ratio. Reload for each combination, scroll the lazy
image into view, and run this in the Console:

```js
const img = document.querySelector('.entry-photo img');
await img.decode();
[img.currentSrc, img.naturalWidth, img.naturalHeight];
```

Expect a local AVIF URL and positive dimensions in all four cases. On a wide
screen the framed photo should float at 400 px and text should wrap beside it.
On a narrow screen text should stack below it, with no overlap or horizontal
overflow. To exercise the PNG fallback, remove only the `<source>` elements
in the browser, then decode again:

```js
document.querySelectorAll('.entry-photo picture source').forEach(source => source.remove());
await new Promise(requestAnimationFrame);
await img.decode();
[img.currentSrc, img.naturalWidth, img.naturalHeight];
```

Expect the local PNG URL and positive dimensions. Reload to restore the page.
The site template references public CDN assets; image delivery and the local
layout CSS do not require provisioning a staging service.

## Discard the preview

Stop the server with Ctrl-C and exit the dedicated shell when done. The shell
removes the disposable folder, including the local account, SQLite database,
virtual environment, original PNG, and generated media. Keep verification notes
or screenshots outside that folder. Local results do not verify publication,
production media, or production caching.
