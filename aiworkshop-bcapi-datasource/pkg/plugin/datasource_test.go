package plugin

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

func TestQueryData(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		resp := map[string]interface{}{
			"last_updated": 1234567890,
			"ttl":          0,
			"data": map[string]interface{}{
				"stations": []map[string]interface{}{
					{
						"station_id":          "1",
						"num_bikes_available":  5,
						"num_docks_available":  10,
						"is_installed":         1,
						"is_renting":           1,
						"is_returning":         1,
						"last_reported":        1234567890,
						"status":               "IN_SERVICE",
					},
				},
			},
		}
		json.NewEncoder(w).Encode(resp)
	}))
	defer srv.Close()

	ds := &Datasource{
		httpClient: srv.Client(),
		baseURL:    srv.URL + "/",
		apiKey:     "test-key",
	}

	queryJSON, _ := json.Marshal(queryModel{Endpoint: "station_status"})

	resp, err := ds.QueryData(
		context.Background(),
		&backend.QueryDataRequest{
			Queries: []backend.DataQuery{
				{RefID: "A", JSON: queryJSON},
			},
		},
	)
	if err != nil {
		t.Fatal(err)
	}

	if len(resp.Responses) != 1 {
		t.Fatal("QueryData must return a response")
	}

	r := resp.Responses["A"]
	if r.Error != nil {
		t.Fatalf("unexpected error: %v", r.Error)
	}
	if len(r.Frames) != 1 {
		t.Fatalf("expected 1 frame, got %d", len(r.Frames))
	}
	if r.Frames[0].Rows() != 1 {
		t.Fatalf("expected 1 row, got %d", r.Frames[0].Rows())
	}
}
