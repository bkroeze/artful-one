"""The approved Blood Lotus plan adds a public static animation and full source."""

import pytest
from django.contrib.staticfiles import finders
from django.urls import reverse

from sketches.models import Animation


@pytest.mark.django_db
def test_blood_lotus_is_seeded_and_linked_without_loading_its_assets(client):
    animation = Animation.objects.get(slug="blood-lotus")
    assert animation.name == "Blood Lotus"
    assert not animation.is_draft
    response = client.get("/art/")
    assert response.status_code == 200
    assert animation in response.context["animations"]
    assert (
        reverse("animation_detail", kwargs={"slug": "blood-lotus"})
        in response.content.decode()
    )
    assert "/static/art/blood-lotus/" not in response.content.decode()


@pytest.mark.django_db
@pytest.mark.parametrize(
    "path", ["/animations/blood-lotus", "/animations/blood-lotus/"]
)
def test_blood_lotus_detail_uses_local_assets_and_exposes_viewers(client, path):
    response = client.get(path)
    assert response.status_code == 200
    content = response.content.decode()
    assert 'href="/art/"' in content
    assert 'data-wasm-url="/static/art/blood-lotus/v1/lotus.wasm"' in content
    assert 'data-source-url="/static/art/blood-lotus/v1/main.blood.txt"' in content
    assert 'src="/static/art/blood-lotus/v1/app.js"' in content
    assert 'href="/static/art/blood-lotus/v1/style.css"' in content
    assert 'id="source-open"' in content and 'id="tests-open"' in content
    assert 'name="flower" value="0" checked' in content
    assert 'name="flower" value="1"' in content
    for name in ("app.js", "style.css", "lotus.wasm", "main.blood.txt"):
        assert finders.find(f"art/blood-lotus/v1/{name}")
