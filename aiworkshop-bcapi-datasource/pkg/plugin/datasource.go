package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/instancemgmt"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/grafana/grafana-plugin-sdk-go/data"

	"github.com/aiworkshop/bcapi/pkg/models"
)

var (
	_ backend.QueryDataHandler    = (*Datasource)(nil)
	_ backend.CheckHealthHandler  = (*Datasource)(nil)
	_ backend.CallResourceHandler = (*Datasource)(nil)
	_ instancemgmt.InstanceDisposer = (*Datasource)(nil)
)

type Datasource struct {
	httpClient *http.Client
	baseURL    string
	urlSuffix  string
	apiKey     string
	gbfsUrl    string
	feedURLs   map[string]string
	feedOnce   sync.Once
	feedErr    error
}

func NewDatasource(ctx context.Context, settings backend.DataSourceInstanceSettings) (instancemgmt.Instance, error) {
	config, err := models.LoadPluginSettings(settings)
	if err != nil {
		return nil, fmt.Errorf("load settings: %w", err)
	}

	baseURL := config.ApiUrl
	if baseURL == "" {
		baseURL = "https://cc-workshop-proxy.grafana.fun/bcapi/"
	}
	if !strings.HasSuffix(baseURL, "/") {
		baseURL += "/"
	}

	return &Datasource{
		httpClient: &http.Client{},
		baseURL:    baseURL,
		urlSuffix:  config.UrlSuffix,
		apiKey:     config.Secrets.ApiKey,
		gbfsUrl:    config.GbfsUrl,
	}, nil
}

func (d *Datasource) Dispose() {}

// GBFS discovery types

type gbfsDiscovery struct {
	Data map[string]gbfsLangFeeds `json:"data"`
}

type gbfsLangFeeds struct {
	Feeds []gbfsFeed `json:"feeds"`
}

type gbfsFeed struct {
	Name string `json:"name"`
	URL  string `json:"url"`
}

func (d *Datasource) ensureFeeds() error {
	if d.gbfsUrl == "" {
		return nil
	}
	d.feedOnce.Do(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		urls, err := d.discoverFeeds(ctx, d.gbfsUrl)
		if err != nil {
			log.DefaultLogger.Warn("GBFS discovery failed", "url", d.gbfsUrl, "error", err)
			d.feedErr = err
			return
		}
		d.feedURLs = urls
	})
	return d.feedErr
}

func (d *Datasource) discoverFeeds(ctx context.Context, gbfsURL string) (map[string]string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, gbfsURL, nil)
	if err != nil {
		return nil, fmt.Errorf("create request: %w", err)
	}

	resp, err := d.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch discovery: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("discovery returned %d: %s", resp.StatusCode, string(body))
	}

	var discovery gbfsDiscovery
	if err := json.NewDecoder(resp.Body).Decode(&discovery); err != nil {
		return nil, fmt.Errorf("decode discovery: %w", err)
	}

	var feeds []gbfsFeed
	if langFeeds, ok := discovery.Data["en"]; ok {
		feeds = langFeeds.Feeds
	} else {
		for _, langFeeds := range discovery.Data {
			feeds = langFeeds.Feeds
			break
		}
	}

	if len(feeds) == 0 {
		return nil, fmt.Errorf("no feeds found in discovery response")
	}

	feedURLs := make(map[string]string, len(feeds))
	for _, f := range feeds {
		feedURLs[f.Name] = f.URL
	}

	return feedURLs, nil
}

// API response types

type apiResponse struct {
	Data json.RawMessage `json:"data"`
}

type stationsWrapper struct {
	Stations json.RawMessage `json:"stations"`
}

type stationInfo struct {
	StationID         string  `json:"station_id"`
	Name              string  `json:"name"`
	Lat               float64 `json:"lat"`
	Lon               float64 `json:"lon"`
	Capacity          int64   `json:"capacity"`
	Address           string  `json:"address"`
	IsChargingStation bool    `json:"is_charging_station"`
	IsCharging        bool    `json:"is_charging"`
}

type bikeTypes struct {
	Mechanical int64 `json:"mechanical"`
	Ebike      int64 `json:"ebike"`
}

type stationStatus struct {
	StationID              string    `json:"station_id"`
	NumBikesAvailable      int64     `json:"num_bikes_available"`
	NumDocksAvailable      int64     `json:"num_docks_available"`
	NumBikesAvailableTypes bikeTypes `json:"num_bikes_available_types"`
	NumEbikesAvailable     int64     `json:"num_ebikes_available"`
	NumBikesDisabled       int64     `json:"num_bikes_disabled"`
	NumDocksDisabled       int64     `json:"num_docks_disabled"`
	IsInstalled            int64     `json:"is_installed"`
	IsRenting              int64     `json:"is_renting"`
	IsReturning            int64     `json:"is_returning"`
	LastReported           int64     `json:"last_reported"`
	Status                 string    `json:"status"`
}

type queryModel struct {
	Endpoint  string `json:"endpoint"`
	StationID string `json:"stationId"`
}

func (d *Datasource) doRequest(ctx context.Context, endpoint string) ([]byte, error) {
	if err := d.ensureFeeds(); err != nil {
		return nil, fmt.Errorf("gbfs discovery: %w", err)
	}
	url := d.baseURL + endpoint + d.urlSuffix
	if feedURL, ok := d.feedURLs[endpoint]; ok {
		url = feedURL
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, fmt.Errorf("create request: %w", err)
	}
	if d.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+d.apiKey)
	}

	resp, err := d.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("do request: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("unexpected status %d: %s", resp.StatusCode, string(body))
	}

	return io.ReadAll(resp.Body)
}

func (d *Datasource) parseStations(raw []byte, target interface{}) error {
	var apiResp apiResponse
	if err := json.Unmarshal(raw, &apiResp); err != nil {
		return fmt.Errorf("unmarshal api response: %w", err)
	}
	var wrapper stationsWrapper
	if err := json.Unmarshal(apiResp.Data, &wrapper); err != nil {
		return fmt.Errorf("unmarshal data wrapper: %w", err)
	}
	return json.Unmarshal(wrapper.Stations, target)
}

// QueryData handles multiple queries and returns multiple responses.
func (d *Datasource) QueryData(ctx context.Context, req *backend.QueryDataRequest) (*backend.QueryDataResponse, error) {
	response := backend.NewQueryDataResponse()

	for _, q := range req.Queries {
		res := d.query(ctx, q)
		response.Responses[q.RefID] = res
	}

	return response, nil
}

func (d *Datasource) query(ctx context.Context, query backend.DataQuery) backend.DataResponse {
	var qm queryModel
	if err := json.Unmarshal(query.JSON, &qm); err != nil {
		return backend.ErrDataResponse(backend.StatusBadRequest, fmt.Sprintf("json unmarshal: %v", err))
	}

	switch qm.Endpoint {
	case "station_status":
		return d.queryStationStatus(ctx)
	case "station_information":
		return d.queryStationInfo(ctx, qm.StationID)
	default:
		return backend.ErrDataResponse(backend.StatusBadRequest, fmt.Sprintf("unknown endpoint: %s", qm.Endpoint))
	}
}

func (d *Datasource) queryStationStatus(ctx context.Context) backend.DataResponse {
	raw, err := d.doRequest(ctx, "station_status")
	if err != nil {
		return backend.ErrDataResponse(backend.StatusInternal, fmt.Sprintf("api request: %v", err))
	}

	var stations []stationStatus
	if err := d.parseStations(raw, &stations); err != nil {
		return backend.ErrDataResponse(backend.StatusInternal, fmt.Sprintf("parse stations: %v", err))
	}

	ids := make([]string, len(stations))
	bikes := make([]int64, len(stations))
	docks := make([]int64, len(stations))
	mechanical := make([]int64, len(stations))
	ebike := make([]int64, len(stations))
	bikesDisabled := make([]int64, len(stations))
	docksDisabled := make([]int64, len(stations))
	installed := make([]int64, len(stations))
	renting := make([]int64, len(stations))
	returning := make([]int64, len(stations))
	lastReported := make([]int64, len(stations))
	statuses := make([]string, len(stations))

	for i, s := range stations {
		ids[i] = s.StationID
		bikes[i] = s.NumBikesAvailable
		docks[i] = s.NumDocksAvailable

		eb := s.NumBikesAvailableTypes.Ebike
		mech := s.NumBikesAvailableTypes.Mechanical
		if eb == 0 && mech == 0 && s.NumBikesAvailable > 0 {
			eb = s.NumEbikesAvailable
			mech = s.NumBikesAvailable - eb
			if mech < 0 {
				mech = 0
			}
		}
		mechanical[i] = mech
		ebike[i] = eb

		bikesDisabled[i] = s.NumBikesDisabled
		docksDisabled[i] = s.NumDocksDisabled
		installed[i] = s.IsInstalled
		renting[i] = s.IsRenting
		returning[i] = s.IsReturning
		lastReported[i] = s.LastReported

		st := s.Status
		if st == "" && s.IsInstalled == 1 && s.IsRenting == 1 {
			st = "IN_SERVICE"
		} else if st == "" {
			st = "NOT_IN_SERVICE"
		}
		statuses[i] = st
	}

	frame := data.NewFrame("station_status",
		data.NewField("station_id", nil, ids),
		data.NewField("num_bikes_available", nil, bikes),
		data.NewField("num_docks_available", nil, docks),
		data.NewField("num_mechanical_available", nil, mechanical),
		data.NewField("num_ebike_available", nil, ebike),
		data.NewField("num_bikes_disabled", nil, bikesDisabled),
		data.NewField("num_docks_disabled", nil, docksDisabled),
		data.NewField("is_installed", nil, installed),
		data.NewField("is_renting", nil, renting),
		data.NewField("is_returning", nil, returning),
		data.NewField("last_reported", nil, lastReported),
		data.NewField("status", nil, statuses),
	)

	return backend.DataResponse{Frames: data.Frames{frame}}
}

func (d *Datasource) queryStationInfo(ctx context.Context, stationID string) backend.DataResponse {
	raw, err := d.doRequest(ctx, "station_information")
	if err != nil {
		return backend.ErrDataResponse(backend.StatusInternal, fmt.Sprintf("api request: %v", err))
	}

	var stations []stationInfo
	if err := d.parseStations(raw, &stations); err != nil {
		return backend.ErrDataResponse(backend.StatusInternal, fmt.Sprintf("parse stations: %v", err))
	}

	if stationID != "" {
		filtered := make([]stationInfo, 0, 1)
		for _, s := range stations {
			if s.StationID == stationID {
				filtered = append(filtered, s)
				break
			}
		}
		stations = filtered
	}

	ids := make([]string, len(stations))
	names := make([]string, len(stations))
	lats := make([]float64, len(stations))
	lons := make([]float64, len(stations))
	caps := make([]int64, len(stations))
	addrs := make([]string, len(stations))
	charging := make([]int64, len(stations))

	for i, s := range stations {
		ids[i] = s.StationID
		names[i] = s.Name
		lats[i] = s.Lat
		lons[i] = s.Lon
		caps[i] = s.Capacity
		addrs[i] = s.Address
		if s.IsChargingStation || s.IsCharging {
			charging[i] = 1
		}
	}

	frame := data.NewFrame("station_information",
		data.NewField("station_id", nil, ids),
		data.NewField("name", nil, names),
		data.NewField("lat", nil, lats),
		data.NewField("lon", nil, lons),
		data.NewField("capacity", nil, caps),
		data.NewField("address", nil, addrs),
		data.NewField("is_charging_station", nil, charging),
	)

	return backend.DataResponse{Frames: data.Frames{frame}}
}

// CheckHealth verifies the datasource configuration and connectivity.
func (d *Datasource) CheckHealth(ctx context.Context, _ *backend.CheckHealthRequest) (*backend.CheckHealthResult, error) {
	if err := d.ensureFeeds(); err != nil {
		return &backend.CheckHealthResult{
			Status:  backend.HealthStatusError,
			Message: fmt.Sprintf("GBFS discovery failed: %v", err),
		}, nil
	}
	if d.feedURLs != nil {
		if _, ok := d.feedURLs["station_status"]; !ok {
			return &backend.CheckHealthResult{
				Status:  backend.HealthStatusError,
				Message: "GBFS discovery succeeded but station_status feed not found",
			}, nil
		}
		if _, ok := d.feedURLs["station_information"]; !ok {
			return &backend.CheckHealthResult{
				Status:  backend.HealthStatusError,
				Message: "GBFS discovery succeeded but station_information feed not found",
			}, nil
		}
	}

	_, err := d.doRequest(ctx, "station_status")
	if err != nil {
		if d.apiKey == "" && d.feedURLs == nil {
			return &backend.CheckHealthResult{
				Status:  backend.HealthStatusError,
				Message: "API key is missing",
			}, nil
		}
		return &backend.CheckHealthResult{
			Status:  backend.HealthStatusError,
			Message: fmt.Sprintf("API request failed: %v", err),
		}, nil
	}

	return &backend.CheckHealthResult{
		Status:  backend.HealthStatusOk,
		Message: "Data source is working",
	}, nil
}

// CallResource serves resource requests from the frontend (e.g. station list for dropdowns).
func (d *Datasource) CallResource(ctx context.Context, req *backend.CallResourceRequest, sender backend.CallResourceResponseSender) error {
	if req.Path != "stations" {
		return sender.Send(&backend.CallResourceResponse{
			Status: http.StatusNotFound,
			Body:   []byte(`{"error":"not found"}`),
		})
	}

	raw, err := d.doRequest(ctx, "station_information")
	if err != nil {
		return sender.Send(&backend.CallResourceResponse{
			Status: http.StatusBadGateway,
			Body:   []byte(fmt.Sprintf(`{"error":%q}`, err.Error())),
		})
	}

	var stations []stationInfo
	if err := d.parseStations(raw, &stations); err != nil {
		return sender.Send(&backend.CallResourceResponse{
			Status: http.StatusInternalServerError,
			Body:   []byte(fmt.Sprintf(`{"error":%q}`, err.Error())),
		})
	}

	type option struct {
		Label string `json:"label"`
		Value string `json:"value"`
	}
	opts := make([]option, len(stations))
	for i, s := range stations {
		opts[i] = option{Label: s.Name, Value: s.StationID}
	}

	body, err := json.Marshal(opts)
	if err != nil {
		return sender.Send(&backend.CallResourceResponse{
			Status: http.StatusInternalServerError,
			Body:   []byte(fmt.Sprintf(`{"error":%q}`, err.Error())),
		})
	}

	return sender.Send(&backend.CallResourceResponse{
		Status: http.StatusOK,
		Headers: map[string][]string{
			"Content-Type": {"application/json"},
		},
		Body: body,
	})
}
