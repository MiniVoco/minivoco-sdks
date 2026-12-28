package minivoco

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestClient(t *testing.T) {
	type seen struct{ method, uri, auth, ua, body, idem string }
	var got []seen
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		got = append(got, seen{r.Method, r.URL.RequestURI(), r.Header.Get("Authorization"), r.Header.Get("User-Agent"), string(b), r.Header.Get("Idempotency-Key")})
		switch {
		case strings.HasPrefix(r.URL.Path, "/v1/calls/bad"):
			w.Header().Set("X-Request-ID", "req_1")
			w.WriteHeader(404)
			_, _ = w.Write([]byte(`{"error":{"code":"call_not_found","message":"call not found"}}`))
		case strings.HasSuffix(r.URL.Path, "/download"):
			_, _ = w.Write([]byte("RIFF"))
		case r.Method == "DELETE":
			w.WriteHeader(204)
		case r.URL.Path == "/v1/calls" && r.Method == "GET":
			_, _ = w.Write([]byte(`{"data":[{"id":"call_1"}]}`))
		default:
			_, _ = w.Write([]byte(`{"data":{"id":"call_1","status":"queued"}}`))
		}
	}))
	defer srv.Close()
	c := New("mv_test_key", WithBaseURL(srv.URL))
	ctx := context.Background()
	from, to, app := "+37052000000", "+37060000000", "app_1"
	created, err := c.Calls.Create(ctx, CreateCall{From: from, To: to, ApplicationID: &app})
	if err != nil || created.Data.ID == nil || *created.Data.ID != "call_1" {
		t.Fatalf("create: %+v %v", created, err)
	}
	if _, err := c.Calls.List(ctx, url.Values{"limit": {"5"}}); err != nil {
		t.Fatal(err)
	}
	muted := true
	if _, err := c.Conferences.UpdateParticipant(ctx, "room a/b", "call_2", ConferenceParticipantPatch{Muted: &muted}); err != nil {
		t.Fatal(err)
	}
	audio, err := c.Recordings.Download(ctx, "rec_1")
	if err != nil || string(audio) != "RIFF" {
		t.Fatalf("download: %q %v", audio, err)
	}
	if err := c.Applications.Delete(ctx, "app_1"); err != nil {
		t.Fatal(err)
	}
	_, err = c.Calls.Get(ctx, "bad")
	var apiErr *Error
	if !errors.As(err, &apiErr) || apiErr.Status != 404 || apiErr.Code != "call_not_found" || apiErr.RequestID != "req_1" {
		t.Fatalf("error: %v", err)
	}

	var body map[string]any
	_ = json.Unmarshal([]byte(got[0].body), &body)
	if got[0].method != "POST" || got[0].uri != "/v1/calls" || got[0].auth != "Bearer mv_test_key" || !strings.HasPrefix(got[0].ua, "minivoco-go/") || body["to"] != to {
		t.Fatalf("create request %+v", got[0])
	}
	if got[1].uri != "/v1/calls?limit=5" || got[2].uri != "/v1/conferences/room%20a%2Fb/participants/call_2" || got[2].body != `{"muted":true}` {
		t.Fatalf("requests %+v", got[1:3])
	}

	kind, confirmation := "order", "cnf_1"
	if _, err := c.Carriers.ConfirmOrder(ctx, ConfirmProviderOrder{Kind: kind, ConfirmationID: confirmation}, "key-1"); err != nil {
		t.Fatal(err)
	}
	if last := got[len(got)-1]; last.uri != "/v1/provider-connections/orders/confirm" || last.idem != "key-1" {
		t.Fatalf("confirm %+v", last)
	}
	if _, err := c.ResellerCarriers.RouteNumber(ctx, "pcn_1", "cnm_1", ResellerCarriersRouteNumberBody{}); err != nil {
		t.Fatal(err)
	}
	if last := got[len(got)-1]; last.method != "PUT" || last.uri != "/v1/reseller/provider-connections/pcn_1/numbers/cnm_1/carrier-route" || last.idem != "" {
		t.Fatalf("route %+v", last)
	}

	if _, err := c.Calls.Redirect(ctx, "call_1", CallsRedirectBody{Actions: []map[string]any{{"say": map[string]any{"text": "Please hold."}}}}); err != nil {
		t.Fatal(err)
	}
	last := got[len(got)-1]
	if last.method != "POST" || last.uri != "/v1/calls/call_1/redirect" || last.body != `{"actions":[{"say":{"text":"Please hold."}}]}` {
		t.Fatalf("redirect request %+v", last)
	}
}

func TestPartnerReportNullableResponses(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/reseller/reports/capacity":
			_, _ = w.Write([]byte(`{"data":{"from":"2026-11-01","to":"2026-12-01","rows":[{"ceiling_concurrent_calls":7},{"ceiling_concurrent_calls":null}]}}`))
		case "/v1/reseller/reports/usage-customer":
			_, _ = w.Write([]byte(`{"data":{"from":"2026-11-01","to":"2026-12-01","dimension":"customer","rows":[{"mos_average":"3.000"},{"mos_average":null}]}}`))
		case "/v1/reseller/reports/contribution":
			_, _ = w.Write([]byte(`{"data":{"from":"2026-11-01","to":"2026-12-01","rows":[{"contribution":"0.070000"},{"contribution":null}],"totals":[],"excluded_costs":[],"label":"Contribution, not net profit"}}`))
		case "/v1/reseller/report-schedules":
			_, _ = w.Write([]byte(`{"data":[{"last_run_at":"2026-12-06T14:30:00Z"},{"last_run_at":null}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	c := New("mv_test_key", WithBaseURL(srv.URL))
	ctx := context.Background()
	query := url.Values{"from": {"2026-11-01"}, "to": {"2026-12-01"}}

	capacity, err := c.PartnerReports.Capacity(ctx, query)
	if err != nil || capacity.Data.Rows[0].CeilingConcurrentCalls == nil || *capacity.Data.Rows[0].CeilingConcurrentCalls != 7 || capacity.Data.Rows[1].CeilingConcurrentCalls != nil {
		t.Fatalf("capacity nullable integer: %+v %v", capacity, err)
	}
	usage, err := c.PartnerReports.UsageByCustomer(ctx, query)
	if err != nil || usage.Data.Rows[0].MosAverage == nil || *usage.Data.Rows[0].MosAverage != "3.000" || usage.Data.Rows[1].MosAverage != nil {
		t.Fatalf("usage nullable string: %+v %v", usage, err)
	}
	contribution, err := c.PartnerReports.Contribution(ctx, query)
	if err != nil || contribution.Data.Rows[0].Contribution == nil || *contribution.Data.Rows[0].Contribution != "0.070000" || contribution.Data.Rows[1].Contribution != nil {
		t.Fatalf("contribution nullable string: %+v %v", contribution, err)
	}
	schedules, err := c.PartnerReports.Schedules(ctx)
	if err != nil || schedules.Data[0].LastRunAt == nil || *schedules.Data[0].LastRunAt != "2026-12-06T14:30:00Z" || schedules.Data[1].LastRunAt != nil {
		t.Fatalf("schedule nullable date-time: %+v %v", schedules, err)
	}
}

func TestCreateScheduleRequiredFieldsMarshal(t *testing.T) {
	body := PartnerReportsCreateScheduleBody{
		Report:          "usage_customer",
		Cadence:         "weekly",
		RecipientEmails: []string{"analyst@example.com"},
	}
	encoded, err := json.Marshal(body)
	if err != nil || string(encoded) != `{"report":"usage_customer","cadence":"weekly","recipient_emails":["analyst@example.com"]}` {
		t.Fatalf("marshal required fields: %s %v", encoded, err)
	}
	zero, err := json.Marshal(PartnerReportsCreateScheduleBody{})
	if err != nil || string(zero) != `{"report":"","cadence":"","recipient_emails":null}` {
		t.Fatalf("required fields must not be omitted: %s %v", zero, err)
	}
}

func TestFieldDefaultsAreAnyValue(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"data":[{"fields":[{"default":"udp"},{"default":true},{"key":"host"}]}]}`))
	}))
	defer srv.Close()
	got, err := New("mv_test_key", WithBaseURL(srv.URL)).Carriers.Types(context.Background())
	if err != nil || len(got.Data) != 1 || len(got.Data[0].Fields) != 3 {
		t.Fatalf("%+v %v", got, err)
	}
	if f := got.Data[0].Fields; f[0].Default != "udp" || f[1].Default != true || f[2].Default != nil {
		t.Errorf("%+v", f)
	}
}

// Required query parameters are checked before any request is sent.
func TestRequiredQueryParameters(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		_, _ = w.Write([]byte(`{"data":[]}`))
	}))
	defer srv.Close()
	c := New("mv_test_key", WithBaseURL(srv.URL))
	if _, err := c.Retail.TaxSummary(context.Background(), nil); err == nil {
		t.Fatal("tax summary without from/to was sent")
	}
	if _, err := c.Retail.AccountingCsv(context.Background(), "ledger", url.Values{"from": {"2026-01-01"}}); err == nil {
		t.Fatal("export without to was sent")
	}
	if calls != 0 {
		t.Fatalf("%d requests sent", calls)
	}
	if _, err := c.Retail.TaxSummary(context.Background(), url.Values{"from": {"2026-01-01"}, "to": {"2026-02-01"}}); err != nil || calls != 1 {
		t.Fatalf("complete query: %v, %d requests", err, calls)
	}
}
