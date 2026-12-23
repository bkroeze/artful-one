import datetime
import json
import re
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path
from unittest import mock

import pytest
from bs4 import BeautifulSoup
from django.conf import settings
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone
from django.utils.text import slugify

from blog.models import ContactMessage, Photo, PreviousTagName, Tag
from blog.templatetags.entry_tags import do_typography_string

from .factories import BlogmarkFactory, EntryFactory, NoteFactory, QuotationFactory


@pytest.mark.django_db(transaction=True)
class TestBlog:
    def test_homepage(self, client):
        db_entries = [
            EntryFactory(),
            EntryFactory(),
            EntryFactory(),
        ]
        BlogmarkFactory()
        QuotationFactory()
        NoteFactory()
        response = client.get("/")
        entries = response.context["entries"]
        assert [e.pk for e in entries] == [
            e.pk for e in sorted(db_entries, key=lambda e: e.created, reverse=True)
        ]
        decoded_content = response.content.decode()
        assert 'aria-label="Engage A Project"' in decoded_content
        assert 'href="/contact/"' in decoded_content

    def test_contact_page(self, client):
        response = client.get("/contact/")
        assert response.status_code == 200
        assert "contact.html" in [template.name for template in response.templates]
        decoded_content = response.content.decode()
        for label in (
            "First and Last Name",
            "LinkedIn or X URL",
            "Company Name",
            "Email Address",
            "Quick Project Brief",
        ):
            assert label in decoded_content
        assert "Engage me for a project" in decoded_content
        assert "Artful.one" in decoded_content
        assert "Full-Stack-Development" in decoded_content
        assert "32 years" in decoded_content
        assert "<video" not in decoded_content
        assert (
            'id="contact-retro-futurism" class="contact-animation" role="img"'
            in decoded_content
        )
        assert (
            'aria-label="Retro-futurist contact signal assembled from geometric forms"'
            in decoded_content
        )
        assert '<svg viewBox="0 0 400 400"' in decoded_content
        assert "BUREAU DE LIAISON" in decoded_content
        assert 'href="/static/contact/retro-futurism.css"' in decoded_content
        assert 'src="/static/contact/retro-futurism.js"' in decoded_content
        assert 'class="contact-submit frm-lined-bamboo"' in decoded_content
        assert 'type="submit"' in decoded_content
        assert 'hx-post="/contact/"' in decoded_content
        assert 'hx-target="#contact-form-panel"' in decoded_content
        assert 'hx-swap="outerHTML"' in decoded_content
        assert "htmx.org" in decoded_content
        assert (
            'id="contact-name" name="name" type="text" autocomplete="name" maxlength="120" required'
            in decoded_content
        )
        assert (
            'id="contact-email" name="email" type="email" autocomplete="email" maxlength="254" required'
            in decoded_content
        )
        assert (
            'id="contact-brief" name="brief" rows="7" maxlength="4000" required'
            in decoded_content
        )

    def test_contact_page_htmx_post_saves_sends_and_clears_form(self, client, settings):
        settings.MAILGUN_API_KEY = "test-key"
        settings.MAILGUN_DOMAIN = "mg.example.com"
        settings.MAILGUN_API_URL = "https://api.mailgun.test/v3"
        settings.MAILGUN_FROM_EMAIL = "Artful.One Contact <contact@example.com>"
        settings.CONTACT_EMAIL = "bruce@example.com"
        response_mock = mock.Mock()
        response_mock.json.return_value = {"id": "<mailgun-id>"}
        with mock.patch(
            "blog.views.requests.post", return_value=response_mock
        ) as post_mock:
            response = client.post(
                "/contact/",
                {
                    "name": "Ada Lovelace",
                    "social_url": "https://www.linkedin.com/in/ada",
                    "company": "Analytical Engines",
                    "email": "ada@example.com",
                    "brief": "Please help with an ecommerce build.",
                },
                HTTP_HX_REQUEST="true",
            )

        assert response.status_code == 200
        decoded_content = response.content.decode()
        assert "I will get back to you within 2 business days" in decoded_content
        assert 'id="contact-form-panel"' in decoded_content
        assert 'value="Ada Lovelace"' not in decoded_content
        assert "Please help with an ecommerce build." not in decoded_content
        contact_message = ContactMessage.objects.get()
        assert contact_message.name == "Ada Lovelace"
        assert contact_message.email == "ada@example.com"
        assert contact_message.brief == "Please help with an ecommerce build."
        assert contact_message.mailgun_status == "sent"
        assert contact_message.mailgun_message_id == "<mailgun-id>"
        post_mock.assert_called_once()
        _, kwargs = post_mock.call_args
        assert kwargs["auth"] == ("api", "test-key")
        assert kwargs["data"]["to"] == "bruce@example.com"
        assert kwargs["data"]["h:Reply-To"] == "ada@example.com"
        assert "Please help with an ecommerce build." in kwargs["data"]["text"]
        response_mock.raise_for_status.assert_called_once()

    def test_contact_page_post_enforces_brief_max_length(self, client):
        with mock.patch("blog.views.requests.post") as post_mock:
            response = client.post(
                "/contact/",
                {
                    "name": "Ada Lovelace",
                    "email": "ada@example.com",
                    "brief": "x" * 4001,
                },
            )

        assert response.status_code == 200
        assert ContactMessage.objects.count() == 0
        post_mock.assert_not_called()
        assert (
            "Ensure this value has at most 4000 characters" in response.content.decode()
        )

    def test_other_pages(self, client):
        entry = EntryFactory()
        blogmark = BlogmarkFactory()
        quotation = QuotationFactory()
        note = NoteFactory()
        for path in (
            "/",
            "/{}/".format(entry.created.year),
            entry.get_absolute_url(),
            blogmark.get_absolute_url(),
            quotation.get_absolute_url(),
            note.get_absolute_url(),
            "/{}/".format(entry.created.year),
            "/atom/everything/",
        ):
            response = client.get(path)
            assert response.status_code == 200

    def test_entry(self, client):
        entry = EntryFactory()
        response = client.get(entry.get_absolute_url())
        assert "entry.html" in [template.name for template in response.templates]
        assert response.context["entry"].pk == entry.pk

    def test_entry_markdown_tables_render(self, client):
        entry = EntryFactory(
            body=(
                "| Person | Calories |\n"
                "| --- | --- |\n"
                "| Bruce | 2,080 |\n"
                "| Jessica | 1,500 |"
            ),
            is_markdown=True,
        )
        response = client.get(entry.get_absolute_url())
        decoded_content = response.content.decode()
        assert "<table>" in decoded_content
        assert "<th>Person</th>" in decoded_content
        assert "<td>Bruce</td>" in decoded_content
        assert "| Person | Calories |" not in decoded_content

    def test_entry_photo_renders_floated_picture(self, client, settings, tmp_path):
        settings.MEDIA_ROOT = tmp_path
        settings.MEDIA_URL = "/media/"
        photo = Photo.objects.create(
            title="Kiln Shelf",
            image=SimpleUploadedFile(
                "kiln.gif",
                (
                    b"GIF87a\x01\x00\x01\x00\x80\x01\x00\x00\x00\x00"
                    b"\xff\xff\xff,\x00\x00\x00\x00\x01\x00\x01\x00"
                    b"\x00\x02\x02D\x01\x00;"
                ),
                content_type="image/gif",
            ),
        )
        photo_path = Path(photo.image.path)
        assert photo.image.name.startswith("photos/")
        assert photo.image.url.startswith("/media/photos/")
        assert photo_path.is_relative_to(tmp_path)
        assert photo_path.is_file()

        entry = EntryFactory(photo=photo, picture_size=320)

        response = client.get(entry.get_absolute_url())
        decoded_content = response.content.decode()

        assert 'class="entry-photo frm-blocky-picture"' in decoded_content
        assert 'style="--entry-photo-width: 320px;"' in decoded_content
        assert f'id="{photo.html_id}"' in decoded_content
        assert 'alt="Kiln Shelf"' in decoded_content

    def test_blogmark(self, client):
        blogmark = BlogmarkFactory()
        response = client.get(blogmark.get_absolute_url())
        assert "blogmark.html" in [template.name for template in response.templates]
        assert response.context["blogmark"].pk == blogmark.pk

    def test_quotation(self, client):
        quotation = QuotationFactory()
        response = client.get(quotation.get_absolute_url())
        assert "quotation.html" in [template.name for template in response.templates]
        assert response.context["quotation"].pk == quotation.pk

    def test_note(self, client):
        note = NoteFactory()
        response = client.get(note.get_absolute_url())
        assert "note.html" in [template.name for template in response.templates]
        assert response.context["note"].pk == note.pk

    def test_cache_header_for_old_content(self, client):
        old_date = timezone.now() - datetime.timedelta(days=181)
        entry = EntryFactory(created=old_date)
        response = client.get(entry.get_absolute_url())
        assert response.headers["cache-control"] == "s-maxage=%d" % (24 * 60 * 60)

    def test_no_cache_header_for_recent_content(self, client):
        recent_entry = EntryFactory(created=timezone.now())
        response = client.get(recent_entry.get_absolute_url())
        assert "cache-control" not in response.headers

    def test_archive_year(self, client):
        quotation = QuotationFactory()
        response = client.get("/{}/".format(quotation.created.year))
        assert response.status_code == 200
        assert "archive_year.html" in [template.name for template in response.templates]

    def test_markup(self, client):
        entry = EntryFactory(
            title="Hello & goodbye",
            body="<p>First paragraph</p><p>Second paragraph</p>",
        )
        response = client.get(entry.get_absolute_url())
        decoded_content = response.content.decode()
        assert "Hello &amp; goodbye" in decoded_content
        assert re.search(
            r"<p>First paragraph</p>\s*<p>Second paragraph</p>", decoded_content
        )

    def test_update_blogmark_runs_commit_hooks(self):
        # This was throwing errors on upgrade Django 2.2 to 2.2.1
        blogmark = BlogmarkFactory()
        assert blogmark.pk
        blogmark.commentary = "hello there"
        blogmark.save()

    def test_do_typography_string(self):
        for input, expected in (
            ("Hello, world", "Hello, world"),
            ('Hello, "world"!', "Hello, “world”!"),
            ("Hello, world's!", "Hello, world’s!"),
            ('Hello, <"world"!', "Hello, <“world”!"),
            # Do not do these ones:
            ('Hello, <"world">!', 'Hello, <"world">!'),
            ("Hello, <'world'>!", "Hello, <'world'>!"),
            # This caused a recursion error at one point
            (
                """Should you pin your library's dependencies using "click>=7,<8" or "click~=7.0"? Henry Schreiner's short answer is no, and his long answer is an exhaustive essay covering every conceivable aspect of this thorny Python packaging problem.""",
                'Should you pin your library\'s dependencies using "click>=7,<8" or "click~=7.0"? Henry Schreiner\'s short answer is no, and his long answer is an exhaustive essay covering every conceivable aspect of this thorny Python packaging problem.',
            ),
        ):
            assert do_typography_string(input) == expected

    def test_rename_tag_creates_previous_tag_name(self, client):
        tag = Tag.objects.create(tag="old-name")
        tag.entry_set.create(
            title="Test entry",
            body="Test entry body",
            created="2020-01-01T00:00:00+00:00",
        )
        assert client.get("/tags/old-name/").status_code == 200
        assert client.get("/tags/new-name/").status_code == 404
        tag.rename_tag("new-name")
        assert tag.tag == "new-name"
        previous_tag_name = PreviousTagName.objects.get(tag=tag)
        assert previous_tag_name.previous_name == "old-name"
        assert client.get("/tags/old-name/").status_code == 301
        assert client.get("/tags/new-name/").status_code == 200

    def test_tag_with_hyphen(self):
        tag = Tag.objects.create(tag="tag-with-hyphen")
        assert tag.tag == "tag-with-hyphen"

    def test_draft_items_not_displayed(self, client):
        # All four content types share the dated detail route.
        draft_entry = EntryFactory(
            is_draft=True, slug="draft-entry", title="draftentry"
        )
        draft_blogmark = BlogmarkFactory(
            is_draft=True, slug="draft-blogmark", link_title="draftblogmark"
        )
        draft_quotation = QuotationFactory(
            is_draft=True, slug="draft-quotation", source="draftquotation"
        )
        draft_note = NoteFactory(is_draft=True, slug="draft-note", body="draftnote")
        random_slug = slugify(f"testing-{uuid.uuid4()}")
        testing = Tag.objects.get_or_create(tag=random_slug)[0]

        live_entry = EntryFactory(
            slug="published-entry", title="publishedentry", created=draft_entry.created
        )
        live_blogmark = BlogmarkFactory(
            slug="published-blogmark",
            link_title="publishedblogmark",
            created=draft_blogmark.created,
        )
        live_quotation = QuotationFactory(
            slug="published-quotation",
            source="publishedquotation",
            created=draft_quotation.created,
        )
        live_note = NoteFactory(
            slug="published-note", body="publishednote", created=draft_note.created
        )

        for obj in (
            draft_entry,
            draft_blogmark,
            draft_quotation,
            draft_note,
            live_entry,
            live_blogmark,
            live_quotation,
            live_note,
        ):
            obj.tags.add(testing)

        paths = (
            "/",  # Homepage
            "/{}/".format(draft_entry.created.year),
            "/{}/{}/".format(
                draft_entry.created.year, draft_entry.created.strftime("%b")
            ),
            "/{}/{}/{}/".format(
                draft_entry.created.year,
                draft_entry.created.strftime("%b"),
                draft_entry.created.day,
            ),
            f"/search/?q={random_slug}",
            f"/tags/{random_slug}/",
            live_entry.get_absolute_url(),
        )

        counts = json.loads(client.get(f"/tags-autocomplete/?q={random_slug}").content)
        assert counts["tags"][0] == {
            **counts["tags"][0],
            "tag": random_slug,
            "description": "",
            "total_entry": 1,
            "total_blogmark": 1,
            "total_quotation": 1,
            "total_note": 1,
            "is_exact_match": 1,
            "count": 4,
        }

        for path in paths:
            response = client.get(path)
            assert "draftentry" not in response.content.decode()

        robots_fragment = '<meta name="robots" content="noindex">'
        draft_warning_fragment = "This is a draft post"

        for obj in (draft_entry, draft_blogmark, draft_quotation, draft_note):
            detail_path = obj.get_absolute_url()
            draft_response = client.get(detail_path)
            assert draft_response.status_code == 200
            assert draft_response.context["item"] == obj
            content = draft_response.content.decode()
            assert robots_fragment in content
            assert draft_warning_fragment in content
            assert (
                draft_response.headers["cache-control"]
                == "private, no-cache, no-store, must-revalidate"
            )

            obj.is_draft = False
            obj.save()

            published_response = client.get(detail_path)
            assert published_response.status_code == 200
            assert published_response.context["item"] == obj
            content = published_response.content.decode()
            assert robots_fragment not in content
            assert draft_warning_fragment not in content
            assert "cache-control" not in published_response.headers

        counts2 = json.loads(client.get(f"/tags-autocomplete/?q={random_slug}").content)
        assert counts2["tags"][0] == {
            **counts2["tags"][0],
            "tag": random_slug,
            "description": "",
            "total_entry": 2,
            "total_blogmark": 2,
            "total_quotation": 2,
            "total_note": 2,
            "is_exact_match": 1,
            "count": 8,
        }

        for path in paths:
            response4 = client.get(path)
            assert "draftentry" in response4.content.decode()

    def test_draft_items_not_in_feeds(self, client):
        draft_entry = EntryFactory(is_draft=True, title="draftentry")
        draft_blogmark = BlogmarkFactory(is_draft=True, link_title="draftblogmark")
        draft_quotation = QuotationFactory(is_draft=True, source="draftquotation")

        response1 = client.get("/atom/entries/")
        assert draft_entry.title not in response1.content.decode()

        response2 = client.get("/atom/links/")
        assert draft_blogmark.link_title not in response2.content.decode()

        response3 = client.get("/atom/everything/")
        assert draft_entry.title not in response3.content.decode()
        assert draft_blogmark.link_title not in response3.content.decode()
        assert draft_quotation.source not in response3.content.decode()

        # Change draft status and check they show up
        draft_entry.is_draft = False
        draft_entry.save()

        draft_blogmark.is_draft = False
        draft_blogmark.save()

        draft_quotation.is_draft = False
        draft_quotation.save()

        response4 = client.get("/atom/entries/")
        assert draft_entry.title in response4.content.decode()

        response5 = client.get("/atom/links/")
        assert draft_blogmark.link_title in response5.content.decode()

        response6 = client.get("/atom/everything/")
        assert draft_entry.title in response6.content.decode()
        assert draft_blogmark.link_title in response6.content.decode()
        assert draft_quotation.source in response6.content.decode()

    def test_entries_feed_includes_subscribe_note(self, client):
        EntryFactory()
        response = client.get("/atom/entries/")
        assert "You are only seeing the" in response.content.decode()

    def test_og_description_strips_markdown(self, client):
        blogmark = BlogmarkFactory(
            commentary="This **has** *markdown*", use_markdown=True
        )
        response = client.get(blogmark.get_absolute_url())
        content = response.content.decode()
        assert '<meta property="og:description" content="This has markdown"' in content

        note = NoteFactory(body="A note with **bold** text")
        response = client.get(note.get_absolute_url())
        content = response.content.decode()
        assert (
            '<meta property="og:description" content="A note with bold text"' in content
        )

    def test_og_description_escapes_quotes(self, client):
        blogmark = BlogmarkFactory(
            commentary='Fun new "live music model" release', use_markdown=True
        )
        response = client.get(blogmark.get_absolute_url())
        assert (
            '<meta property="og:description" content="Fun new &quot;live music model&quot; release"'
            in response.content.decode()
        )

    def test_blogmark_title_used_for_page_and_feed(self, client):
        blogmark_with_title = BlogmarkFactory(
            link_title="Link Title", title="Custom Title"
        )
        blogmark_without_title = BlogmarkFactory(link_title="Another Link")

        # Page title uses custom title if provided
        response = client.get(blogmark_with_title.get_absolute_url())
        assert "<title>Custom Title</title>" in response.content.decode()

        response2 = client.get(blogmark_without_title.get_absolute_url())
        assert "<title>Another Link</title>" in response2.content.decode()

        # Atom feeds use title if present otherwise link_title
        feed_response = client.get("/atom/links/")
        root = ET.fromstring(feed_response.content)
        ns = {"atom": "http://www.w3.org/2005/Atom"}
        titles = [e.find("atom:title", ns).text for e in root.findall("atom:entry", ns)]
        assert "Custom Title" in titles
        assert "Another Link" in titles
        assert "Link Title" not in titles

        feed_response2 = client.get("/atom/everything/")
        root2 = ET.fromstring(feed_response2.content)
        titles2 = [
            e.find("atom:title", ns).text for e in root2.findall("atom:entry", ns)
        ]
        assert "Custom Title" in titles2
        assert "Another Link" in titles2
        assert "Link Title" not in titles2

    def test_og_description_escapes_quotes_entry(self, client):
        entry = EntryFactory(body='<p>Entry with "quotes" in it</p>')
        response = client.get(entry.get_absolute_url())
        assert (
            '<meta property="og:description" content="Entry with “quotes” in it"'
            in response.content.decode()
        )

    def test_og_description_escapes_quotes_note(self, client):
        note = NoteFactory(body='Note with "quotes" inside')
        response = client.get(note.get_absolute_url())
        assert (
            '<meta property="og:description" content="Note with &quot;quotes&quot; inside"'
            in response.content.decode()
        )

    def test_og_description_escapes_quotes_quotation(self, client):
        quotation = QuotationFactory(quotation='A "quoted" statement', source="Someone")
        response = client.get(quotation.get_absolute_url())
        assert (
            '<meta property="og:description" content="A &quot;quoted&quot; statement"'
            in response.content.decode()
        )

    def test_og_description_escapes_quotes_tag_page(self, client):
        tag = Tag.objects.create(tag="test", description='Tag with "quotes"')
        entry = EntryFactory()
        entry.tags.add(tag)
        response = client.get("/tags/test/")
        content = response.content.decode()
        import re

        # Match curly single quotes around 'test' and allow for both straight or curly single quotes
        assert re.search(
            r'<meta property="og:description" content="1 posts tagged [\u2018\u2019\']test[\u2018\u2019\']',
            content,
        )

    def test_top_tags_page(self, client):
        for i in range(1, 12):
            tag = Tag.objects.create(tag=f"tag{i}")
            for j in range(i):
                entry = EntryFactory(title=f"Entry{i}-{j}")
                entry.tags.add(tag)
        response = client.get("/top-tags/")
        assert response.status_code == 200
        tags_info = response.context["tags_info"]
        assert len(tags_info) == 10
        assert tags_info[0]["tag"].tag == "tag11"
        assert not any(info["tag"].tag == "tag1" for info in tags_info)
        latest = Tag.objects.get(tag="tag11").entry_set.order_by("-created")[0].title
        assert latest in response.content.decode()

    def test_search_title_displays_full_month_name(self, client):
        tag = Tag.objects.create(tag="llm-release")
        entry = EntryFactory(
            created=datetime.datetime(2025, 7, 1, tzinfo=datetime.timezone.utc)
        )
        entry.tags.add(tag)
        response = client.get("/search/?tag=llm-release&year=2025&month=7")
        assert "Posts tagged llm-release in July, 2025" in response.content.decode()

    def test_archive_month_shows_search_and_counts(self, client):
        created = datetime.datetime(2025, 7, 1, tzinfo=datetime.timezone.utc)
        EntryFactory(created=created)
        EntryFactory(created=created)
        BlogmarkFactory(created=created)
        QuotationFactory(created=created)
        response = client.get("/2025/Jul/")
        assert response.status_code == 200
        page = BeautifulSoup(response.content, "html.parser")
        search = page.select_one('main form[action="/search/"]')
        assert search is not None
        assert search.select_one('input[type="hidden"][name="year"]')["value"] == "2025"
        assert search.select_one('input[type="hidden"][name="month"]')["value"] == "7"

        summary = search.find_next_sibling("p")
        assert summary is not None
        summary_text = summary.get_text(strip=True)
        assert summary_text.startswith("4 posts:")
        assert "note" not in summary_text
        assert {
            link["href"]: link.get_text(strip=True) for link in summary.find_all("a")
        } == {
            "/search/?type=entry&year=2025&month=7": "2 entries",
            "/search/?type=blogmark&year=2025&month=7": "1 link",
            "/search/?type=quotation&year=2025&month=7": "1 quote",
        }

    def test_archive_month_includes_notes(self, client):
        created = datetime.datetime(2025, 7, 1, tzinfo=datetime.timezone.utc)
        # Add an entry outside July 2025 so the calendar works
        EntryFactory(
            created=datetime.datetime(2024, 1, 1, tzinfo=datetime.timezone.utc)
        )
        NoteFactory(created=created)
        QuotationFactory(created=created)
        BlogmarkFactory(created=created)
        response = client.get("/2025/Jul/")
        assert response.status_code == 200
        assert "3 posts:" in response.content.decode()
        assert ">1 note</a>" in response.content.decode()
        assert "/search/?type=note&year=2025&month=7" in response.content.decode()

    def test_health_check(self, client):
        response = client.get("/health/")
        assert response.status_code == 200
        assert response.content == b"ok\n"
        assert response.headers["Content-Type"] == "text/plain"

    def test_health_check_middleware_is_first(self):
        assert settings.MIDDLEWARE[0] == "config.healthcheck.HealthCheckMiddleware"

    def test_health_check_requires_exact_trailing_slash_path(self, client):
        response = client.get("/health")
        assert response.status_code == 404
        assert response.content != b"ok\n"
