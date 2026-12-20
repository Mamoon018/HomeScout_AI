"""Model banners must be readable without hiding or changing captured controls."""

from io import BytesIO
from uuid import uuid4

from PIL import Image, ImageChops, ImageDraw

from src.services.apartment_search_sites.screenshot_context import BANNER_HEIGHT, label_screenshot


def test_banners_preserve_every_page_pixel_and_identify_role_and_capture():
    source = Image.new("RGB", (900, 600), "#f6f7ed")
    ImageDraw.Draw(source).rectangle((0, 0, 899, 599), outline="orange", width=3)
    data = BytesIO()
    source.save(data, format="PNG")
    original_bytes = data.getvalue()
    ss_id = uuid4()
    previous = Image.open(BytesIO(label_screenshot(original_bytes, ss_id, "previous")))
    current = Image.open(BytesIO(label_screenshot(original_bytes, ss_id, "current")))
    assert current.size == previous.size == (900, 600 + BANNER_HEIGHT)
    for labeled in (previous, current):
        page = labeled.crop((0, BANNER_HEIGHT, 900, 600 + BANNER_HEIGHT))
        assert ImageChops.difference(page, source).getbbox() is None
        # Both banner lines contain text, in addition to the solid background.
        assert len(labeled.crop((0, 0, 900, 42)).getcolors(900 * 42)) > 1
        assert len(labeled.crop((0, 42, 900, BANNER_HEIGHT)).getcolors(900 * 42)) > 1
    assert ImageChops.difference(previous.crop((0, 0, 900, 42)), current.crop((0, 0, 900, 42))).getbbox()
    different_capture = Image.open(BytesIO(label_screenshot(original_bytes, uuid4(), "current")))
    assert ImageChops.difference(current.crop((0, 42, 900, BANNER_HEIGHT)), different_capture.crop((0, 42, 900, BANNER_HEIGHT))).getbbox()
    assert data.getvalue() == original_bytes


def test_narrow_capture_is_padded_so_the_banner_is_not_clipped():
    data = BytesIO()
    Image.new("RGB", (100, 60), "orange").save(data, format="PNG")
    labeled = Image.open(BytesIO(label_screenshot(data.getvalue(), uuid4(), "current")))
    assert labeled.width > 100 and labeled.height == 60 + BANNER_HEIGHT
    assert labeled.getpixel((0, BANNER_HEIGHT)) == (255, 165, 0)
    assert labeled.getpixel((99, BANNER_HEIGHT + 59)) == (255, 165, 0)
