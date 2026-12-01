import unittest
from datetime import UTC, datetime
from unittest.mock import Mock, call

from botocore.exceptions import ReadTimeoutError

from scripts.sync_library import S3Bucket, StoredObject


class ListObjectsTest(unittest.TestCase):
    def setUp(self):
        self.bucket = S3Bucket.__new__(S3Bucket)
        self.bucket.name = "music"
        self.bucket.client = Mock()
        self.list_page = self.bucket.client.list_objects_v2
        self.prefix = "ttv-music/channel/"
        self.params = {"Bucket": "music", "Prefix": self.prefix}
        self.timeout = ReadTimeoutError(endpoint_url="https://storage.example/music")

    def test_retries_a_smaller_page_at_the_same_position(self):
        date = datetime(2026, 12, 1, tzinfo=UTC)
        keys = [self.prefix + "index.json", self.prefix + "tracks/1.mp3"]
        self.list_page.side_effect = [
            {"Contents": [{"Key": keys[0], "Size": 20, "LastModified": date}],
             "IsTruncated": True, "NextContinuationToken": "resume"},
            self.timeout,
            {"Contents": [{"Key": keys[1], "Size": 100, "LastModified": date}],
             "IsTruncated": False},
        ]

        self.assertEqual(self.bucket.list_objects(self.prefix), {
            keys[0]: StoredObject(20, date),
            keys[1]: StoredObject(100, date),
        })
        self.assertEqual(self.list_page.call_args_list, [
            call(**self.params, MaxKeys=100),
            call(**self.params, MaxKeys=100, ContinuationToken="resume"),
            call(**self.params, MaxKeys=50, ContinuationToken="resume"),
        ])

    def test_stops_after_the_smallest_page_times_out(self):
        self.list_page.side_effect = self.timeout

        with self.assertRaises(ReadTimeoutError):
            self.bucket.list_objects(self.prefix)
        self.assertEqual([args.kwargs["MaxKeys"] for args in self.list_page.call_args_list],
                         [100, 50, 25])

    def test_rejects_an_incomplete_listing_with_no_continuation(self):
        self.list_page.return_value = {"IsTruncated": True}

        with self.assertRaisesRegex(RuntimeError, "did not advance"):
            self.bucket.list_objects(self.prefix)
