import pytest
from bs4 import BeautifulSoup


@pytest.mark.django_db
def test_primary_navigation_has_art_but_not_sketches(client):
    response = client.get("/")

    assert response.status_code == 200
    navigation = BeautifulSoup(response.content, "html.parser").select_one(
        'nav[aria-label="Primary navigation"]'
    )
    assert navigation is not None

    links = [
        (link.get_text(strip=True), link["href"])
        for link in navigation.select("a[href]")
    ]
    art_links = [
        (label, href) for label, href in links if label == "Art" or href == "/art/"
    ]
    assert art_links == [("Art", "/art/")]
    assert not any(label == "Sketches" or href == "/sketch/" for label, href in links)
