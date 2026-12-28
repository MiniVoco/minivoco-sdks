import json
import os
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from minivoco import MiniVoco, MiniVocoError  # noqa: E402

SEEN = []


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def handle_any(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n)) if n else None
        SEEN.append({"method": self.command, "path": self.path, "auth": self.headers.get("Authorization"), "ua": self.headers.get("User-Agent"), "idem": self.headers.get("Idempotency-Key"), "body": body})
        if self.path.startswith("/v1/calls/bad"):
            self.send_response(404)
            self.send_header("Content-Type", "application/json")
            self.send_header("X-Request-ID", "req_1")
            self.end_headers()
            self.wfile.write(json.dumps({"error": {"code": "call_not_found", "message": "call not found"}}).encode())
            return
        if self.path.endswith("/download"):
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.end_headers()
            self.wfile.write(b"RIFF")
            return
        if self.command == "DELETE":
            self.send_response(204)
            self.end_headers()
            return
        if self.path.startswith("/v1/reseller/reports/capacity?"):
            payload = {"data": {"from": "2026-11-01", "to": "2026-12-01", "rows": [{"ceiling_concurrent_calls": 7}, {"ceiling_concurrent_calls": None}]}}
        elif self.path.startswith("/v1/reseller/reports/usage-customer?"):
            payload = {"data": {"from": "2026-11-01", "to": "2026-12-01", "dimension": "customer", "rows": [{"mos_average": "3.000"}, {"mos_average": None}]}}
        elif self.path.startswith("/v1/reseller/reports/contribution?"):
            payload = {"data": {"from": "2026-11-01", "to": "2026-12-01", "label": "Contribution, not net profit", "excluded_costs": [], "rows": [{"contribution": "0.070000"}, {"contribution": None}], "totals": []}}
        elif self.path == "/v1/reseller/report-schedules":
            payload = {"data": [{"last_run_at": "2026-12-06T14:30:00Z"}, {"last_run_at": None}]}
        else:
            payload = {"data": {"id": "call_1"}}
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(payload).encode())

    do_GET = do_POST = do_PATCH = do_PUT = do_DELETE = handle_any


class ClientTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.client = MiniVoco(api_key="mv_test_key", base_url="http://127.0.0.1:%d" % cls.server.server_port)

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def test_requests(self):
        SEEN.clear()
        c = self.client
        self.assertEqual(c.calls.create({"from": "+37052000000", "to": "+37060000000", "application_id": "app_1"})["data"]["id"], "call_1")
        c.calls.list(limit=5, status="completed")
        c.conferences.update_participant("room a/b", "call_2", {"muted": True})
        c.insights.report(from_="2026-11-01", compare=True)
        self.assertEqual(c.recordings.download("rec_1"), b"RIFF")
        self.assertIsNone(c.applications.delete("app_1"))
        with self.assertRaises(MiniVocoError) as e:
            c.calls.get("bad")
        self.assertEqual((e.exception.status, e.exception.code, e.exception.request_id), (404, "call_not_found", "req_1"))

        self.assertEqual(SEEN[0]["method"], "POST")
        self.assertEqual(SEEN[0]["path"], "/v1/calls")
        self.assertEqual(SEEN[0]["auth"], "Bearer mv_test_key")
        self.assertTrue(SEEN[0]["ua"].startswith("minivoco-python/"))
        self.assertEqual(SEEN[0]["body"]["to"], "+37060000000")
        self.assertEqual(SEEN[1]["path"], "/v1/calls?limit=5&status=completed")
        self.assertEqual(SEEN[2]["path"], "/v1/conferences/room%20a%2Fb/participants/call_2")
        self.assertEqual(SEEN[3]["path"], "/v1/insights/reports?from=2026-11-01&compare=true")

        c.calls.redirect("call_1", {"url": "https://example.com/next"})
        self.assertEqual((SEEN[-1]["method"], SEEN[-1]["path"]), ("POST", "/v1/calls/call_1/redirect"))
        self.assertEqual(SEEN[-1]["body"], {"url": "https://example.com/next"})

        c.carriers.confirm_order({"kind": "order", "confirmation_id": "cnf_1"}, idempotency_key="key-1")
        self.assertEqual((SEEN[-1]["path"], SEEN[-1]["idem"]), ("/v1/provider-connections/orders/confirm", "key-1"))
        c.carriers.create({"provider_type": "didww", "name": "n", "configuration": {}})
        self.assertIsNone(SEEN[-1]["idem"])
        c.reseller_carriers.route_number("pcn_1", "cnm_1", {})
        self.assertEqual((SEEN[-1]["method"], SEEN[-1]["path"]), ("PUT", "/v1/reseller/provider-connections/pcn_1/numbers/cnm_1/carrier-route"))

    def test_key_required(self):
        saved = os.environ.pop("MINIVOCO_API_KEY", None)
        try:
            with self.assertRaises(ValueError):
                MiniVoco()
        finally:
            if saved:
                os.environ["MINIVOCO_API_KEY"] = saved

    def test_partner_report_nullable_values(self):
        query = {"from_": "2026-11-01", "to": "2026-12-01"}
        capacity = self.client.partner_reports.capacity(**query)
        self.assertEqual([row["ceiling_concurrent_calls"] for row in capacity["data"]["rows"]], [7, None])
        usage = self.client.partner_reports.usage_by_customer(**query)
        self.assertEqual([row["mos_average"] for row in usage["data"]["rows"]], ["3.000", None])
        contribution = self.client.partner_reports.contribution(**query)
        self.assertEqual([row["contribution"] for row in contribution["data"]["rows"]], ["0.070000", None])
        schedules = self.client.partner_reports.schedules()
        self.assertEqual([schedule["last_run_at"] for schedule in schedules["data"]], ["2026-12-06T14:30:00Z", None])


if __name__ == "__main__":
    unittest.main()
