import unittest
from unittest.mock import patch

from fastapi import HTTPException, Request

import accounts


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
