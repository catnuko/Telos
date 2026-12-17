"""The page in a hand: the keyboard does not cover the composer, the controls can be hit, nothing overflows."""
from __future__ import annotations

import threading

import pytest

import test_web_e2e as e2e
from freehand import server


@pytest.fixture()
def page(tmp_path, isolated_home, chrome_binary):
    page = e2e.CDPPage(chrome_binary)
    httpd, hub = server.make_server(tmp_path, 0)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        page.navigate(server.address(httpd, hub))
        page.wait_for("Boolean(view.overview) && document.querySelector('#log .welcome') !== null")
        page.call("Emulation.setEmulatedMedia", {"features": [{"name": "prefers-reduced-motion", "value": "reduce"}]})
        yield page
        assert not page.exceptions
    finally:
        page.close()
        httpd.shutdown()
        httpd.server_close()


def coarse_pointer(page):
    """A phone has a finger, not a cursor: the page must answer to a coarse pointer."""
    page.call("Emulation.setDeviceMetricsOverride", {"width": 390, "height": 844,
                                                     "deviceScaleFactor": 1, "mobile": True})
    page.call("Emulation.setTouchEmulationEnabled", {"enabled": True, "maxTouchPoints": 5})
    return page.eval("matchMedia('(pointer: coarse)').matches")


def test_the_page_asks_for_the_notch_and_for_the_keyboard_to_resize_it(page):
    content = page.eval("document.querySelector('meta[name=viewport]').content")
    assert "viewport-fit=cover" in content
    assert "interactive-widget=resizes-content" in content


def test_the_page_fits_a_narrow_phone(page):
    for width, height in ((390, 844), (320, 568)):
        page.set_viewport(width, height)
        assert page.eval("document.documentElement.scrollWidth - window.innerWidth") <= 1
        assert page.eval("(() => {const r = $('input').getBoundingClientRect(); "
                         "return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; })()")


def test_the_keyboard_does_not_cover_the_composer(page):
    page.set_viewport(390, 844)
    page.eval("window.freehandKeyboard.set(300)")
    assert page.eval("getComputedStyle(document.documentElement).getPropertyValue('--kb-inset').trim()") == "300px"
    assert page.eval("(() => {const r = $('dock').getBoundingClientRect(); return r.bottom <= innerHeight - 295; })()")
    assert page.eval("(() => {const r = $('input').getBoundingClientRect(); "
                     "return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight - 295; })()")
    page.eval("window.freehandKeyboard.set(0)")
    assert page.eval("getComputedStyle(document.documentElement).getPropertyValue('--kb-inset').trim()") == "0px"
    assert page.eval("(() => {const r = $('dock').getBoundingClientRect(); return r.bottom <= innerHeight + 1; })()")


def test_the_composer_is_readable_and_hittable_with_a_finger(page):
    assert coarse_pointer(page)
    assert float(page.eval("parseFloat(getComputedStyle($('input')).fontSize)")) >= 16
    assert page.eval("(() => {const r = $('send').getBoundingClientRect(); "
                     "return r.width >= 40 && r.height >= 40; })()")
    assert page.eval("(() => {const icons = [...document.querySelectorAll('.head-tools > .icon')]; "
                     "return icons.length > 0 && icons.every(i => {const r = i.getBoundingClientRect(); "
                     "return r.width >= 40 && r.height >= 40;}); })()")
    assert page.eval("!$('hint').checkVisibility()")     # a phone has no Enter key to hint about


def test_the_page_holds_when_the_keyboard_comes_and_goes(page):
    page.set_viewport(390, 844)
    for inset in (0, 260, 0):
        page.eval(f"window.freehandKeyboard.set({inset})")
        assert page.eval("(() => {const r = $('input').getBoundingClientRect(); "
                         "return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; })()")
