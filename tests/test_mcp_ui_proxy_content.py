import mcp.types as types

from notebook_intelligence.mcp_ui_proxy import _content_block


def test_text_stays_text():
    block = _content_block({"type": "text", "text": "hi"})

    assert isinstance(block, types.TextContent) and block.text == "hi"


def test_an_image_is_forwarded_as_an_image_so_the_agent_can_show_it_to_its_model():
    block = _content_block({"type": "image", "data": "iVBORw0KGgo=", "mimeType": "image/png"})

    assert isinstance(block, types.ImageContent)
    assert (block.data, block.mimeType) == ("iVBORw0KGgo=", "image/png")


def test_anything_else_is_dropped():
    assert _content_block({"type": "resource", "uri": "x"}) is None
    assert _content_block("not a dict") is None
