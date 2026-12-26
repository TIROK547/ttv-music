import unittest
from unittest.mock import patch

from fastapi import HTTPException, Request

import accounts
import app


class LibraryUrlTest(unittest.TestCase):
    @patch.object(app, "CHANNELS", ("one", "two"))
    def test_new_and_existing_library_paths(self):
        for root in ("tynx", "ttv-music"):
            base = f"https://storage.example/bucket/{root}"
            with patch.object(app, "LIBRARY_URL", f"{base}/one/index.json"):
                urls, original = app.configured_libraries()
                self.assertEqual(original, "one")
                self.assertEqual(urls["two"], f"{base}/two/index.json")


@patch.object(accounts, "SITE_URL", "https://music.tirok.ir")
@patch.dict("os.environ", {"TYNX_SITE_URL": "https://tynx.ir/", "ALTERNATE_SITE_URL": "https://player.example"})
class SiteTest(unittest.TestCase):
    def request(self, **headers):
        values = {"x-ttv-request": "1", **headers}
        return Request({"type": "http", "method": "POST",
                        "headers": [(k.encode(), v.encode()) for k, v in values.items()]})

    def test_existing_sites_and_tynx(self):
        for site in ("https://music.tirok.ir", "https://tynx.ir", "https://player.example"):
            accounts.same_origin(self.request(origin=site))
        with self.assertRaises(HTTPException) as error:
            accounts.same_origin(self.request(origin="https://tynx.ir.example"))
        self.assertEqual(error.exception.status_code, 403)

    def test_links_use_only_trusted_sites(self):
        for header in ("x-tynx-site", "origin"):
            for site in ("https://tynx.ir", "https://music.tirok.ir"):
                self.assertEqual(accounts.frontend_url(self.request(**{header: site})), site)
            self.assertEqual(accounts.frontend_url(self.request(**{header: "https://evil.example"})), accounts.SITE_URL)
