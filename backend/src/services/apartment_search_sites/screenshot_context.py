"""Label model input copies without modifying stored browser captures."""

from io import BytesIO
from typing import Literal
from uuid import UUID

from PIL import Image, ImageDraw, ImageFont


BANNER_HEIGHT = 84
SCREENSHOT_LABELS = {
    "previous": "Previous — comparison only",
    "current": "Current — choose the next action here",
}


def label_screenshot(data: bytes, ss_id: UUID, role: Literal["previous", "current"]) -> bytes:
    title = SCREENSHOT_LABELS[role]
    capture_label = f"Capture: {ss_id}"
    title_font = ImageFont.load_default(size=22)
    capture_font = ImageFont.load_default(size=16)
    heading, instruction = title.split(" — ")
    dash_width = 22
    title_width = title_font.getlength(f"{heading}  {instruction}") + dash_width
    with Image.open(BytesIO(data)) as original:
        # Add space above the page: do not cover badges, crop, or rescale controls.
        width = max(original.width, int(title_width) + 32,
                    int(capture_font.getlength(capture_label)) + 32)
        labeled = Image.new("RGB", (width, original.height + BANNER_HEIGHT), "white")
        labeled.paste(original.convert("RGB"), (0, BANNER_HEIGHT))
    draw = ImageDraw.Draw(labeled)
    draw.rectangle((0, 0, width, BANNER_HEIGHT - 1), fill="#263238" if role == "previous" else "#075e54")
    draw.text((16, 10), heading, font=title_font, fill="white")
    dash_x = 16 + title_font.getlength(heading + " ")
    _, top, _, bottom = title_font.getbbox("M")
    dash_y = 10 + (top + bottom) / 2
    # Pillow's bundled font lacks an em dash. Draw the separator so these banners
    # render consistently without depending on fonts installed on the server.
    draw.line((dash_x, dash_y, dash_x + dash_width, dash_y), fill="white", width=2)
    draw.text((dash_x + dash_width + title_font.getlength(" "), 10), instruction, font=title_font, fill="white")
    draw.text((16, 46), capture_label, font=capture_font, fill="white")
    output = BytesIO()
    labeled.save(output, format="PNG")
    return output.getvalue()
