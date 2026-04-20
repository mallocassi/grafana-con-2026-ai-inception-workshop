import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, SelectableValue } from '@grafana/data';
import { Select, useStyles2, useTheme2, LoadingPlaceholder, Alert, InlineField, Button, Spinner } from '@grafana/ui';
import { PluginPage, getDataSourceSrv, getBackendSrv } from '@grafana/runtime';
import { llm } from '@grafana/llm';
import MapGL, { Marker, Popup } from 'react-map-gl/maplibre';
import 'maplibre-gl/dist/maplibre-gl.css';
import { LandmarkChat } from '../components/LandmarkChat';

const DATASOURCE_TYPE = 'aiworkshop-bcapi-datasource';

const DEFAULT_CENTER = { latitude: 41.3874, longitude: 2.1686 };

const MAP_STYLE_LIGHT = 'https://tiles.openfreemap.org/styles/liberty';
const MAP_STYLE_DARK = 'https://tiles.openfreemap.org/styles/dark';

interface StationInfo {
  station_id: string;
  name: string;
  lat: number;
  lon: number;
  capacity: number;
  address: string;
  is_charging_station: number;
}

interface StationStatus {
  station_id: string;
  num_bikes_available: number;
  num_docks_available: number;
  num_mechanical_available: number;
  num_ebike_available: number;
  num_bikes_disabled: number;
  num_docks_disabled: number;
  is_installed: number;
  is_renting: number;
  is_returning: number;
  last_reported: number;
  status: string;
}

interface Station extends StationInfo {
  num_bikes_available?: number;
  num_docks_available?: number;
  status?: string;
}

interface NetworkStats {
  totalBikesAvailable: number;
  mechanicalBikes: number;
  eBikes: number;
  unclassifiedBikes: number;
  mechanicalPct: number;
  eBikePct: number;
  bikesInUse: number;
  bikesDisabled: number;
  availabilityRate: number;
  totalCapacity: number;
  docksAvailable: number;
  docksDisabled: number;
  dockUtilization: number;
  chargingStations: number;
  chargingStationPct: number;
  totalStations: number;
  inService: number;
  outOfService: number;
  emptyStations: number;
  fullStations: number;
  avgCapacity: number;
}

function pct(numerator: number, denominator: number): number {
  return denominator > 0 ? Math.round((numerator / denominator) * 1000) / 10 : 0;
}

function computeStats(infoRows: StationInfo[], statusRows: StationStatus[]): NetworkStats {
  const totalStations = infoRows.length;
  const totalCapacity = infoRows.reduce((sum, s) => sum + s.capacity, 0);
  const chargingStations = infoRows.filter((s) => s.is_charging_station === 1).length;

  const totalBikesAvailable = statusRows.reduce((sum, s) => sum + s.num_bikes_available, 0);
  const mechanicalBikes = statusRows.reduce((sum, s) => sum + s.num_mechanical_available, 0);
  const eBikes = statusRows.reduce((sum, s) => sum + s.num_ebike_available, 0);
  const bikesDisabled = statusRows.reduce((sum, s) => sum + s.num_bikes_disabled, 0);
  const docksAvailable = statusRows.reduce((sum, s) => sum + s.num_docks_available, 0);
  const docksDisabled = statusRows.reduce((sum, s) => sum + s.num_docks_disabled, 0);
  const inService = statusRows.filter((s) => s.status === 'IN_SERVICE').length;
  const emptyStations = statusRows.filter((s) => s.num_bikes_available === 0).length;
  const fullStations = statusRows.filter((s) => s.num_docks_available === 0).length;

  const unclassifiedBikes = Math.max(0, totalBikesAvailable - mechanicalBikes - eBikes);
  const bikesInUse = Math.max(0, totalCapacity - totalBikesAvailable - docksAvailable - bikesDisabled - docksDisabled);

  return {
    totalBikesAvailable,
    mechanicalBikes,
    eBikes,
    unclassifiedBikes,
    mechanicalPct: pct(mechanicalBikes, totalBikesAvailable),
    eBikePct: pct(eBikes, totalBikesAvailable),
    bikesInUse,
    bikesDisabled,
    availabilityRate: pct(totalBikesAvailable, totalBikesAvailable + bikesDisabled + bikesInUse),
    totalCapacity,
    docksAvailable,
    docksDisabled,
    dockUtilization: pct(totalCapacity - docksAvailable, totalCapacity),
    chargingStations,
    chargingStationPct: pct(chargingStations, totalStations),
    totalStations,
    inService,
    outOfService: totalStations - inService,
    emptyStations,
    fullStations,
    avgCapacity: totalStations > 0 ? Math.round(totalCapacity / totalStations) : 0,
  };
}

function StatCard({
  label,
  value,
  suffix,
  color,
  styles,
}: {
  label: string;
  value: number | string;
  suffix?: string;
  color: string;
  styles: ReturnType<typeof getStyles>;
}) {
  return (
    <div className={styles.statCard} style={{ borderLeftColor: color }}>
      <div className={styles.statLabel}>{label}</div>
      <div className={styles.statValue}>
        {typeof value === 'number' ? value.toLocaleString() : value}
        {suffix && <span className={styles.statSuffix}>{suffix}</span>}
      </div>
    </div>
  );
}

function parseFrameToRows<T>(response: any): T[] {
  const frame = response?.results?.A?.frames?.[0];
  if (!frame) {
    return [];
  }

  const fields: Array<{ name: string }> = frame.schema?.fields || [];
  const values: any[][] = frame.data?.values || [];

  if (fields.length === 0 || values.length === 0 || values[0]?.length === 0) {
    return [];
  }

  const rowCount = values[0].length;
  const rows: T[] = [];

  for (let i = 0; i < rowCount; i++) {
    const row: Record<string, any> = {};
    for (let j = 0; j < fields.length; j++) {
      row[fields[j].name] = values[j][i];
    }
    rows.push(row as T);
  }

  return rows;
}

function queryDatasource(uid: string, endpoint: string) {
  return getBackendSrv().post('/api/ds/query', {
    queries: [
      {
        refId: 'A',
        datasource: { uid, type: DATASOURCE_TYPE },
        endpoint,
      },
    ],
    from: 'now-1h',
    to: 'now',
  });
}

function markerColor(bikes: number | undefined, capacity: number): string {
  if (bikes === undefined || capacity === 0) {
    return '#888';
  }
  const ratio = bikes / capacity;
  if (ratio > 0.5) {
    return '#73bf69';
  }
  if (ratio >= 0.2) {
    return '#ff9830';
  }
  return '#e02f44';
}

function markerSize(capacity: number): number {
  if (capacity >= 40) {
    return 16;
  }
  if (capacity >= 25) {
    return 12;
  }
  return 9;
}

function MapPage() {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const mapStyle = theme.isDark ? MAP_STYLE_DARK : MAP_STYLE_LIGHT;

  const datasourceOptions = useMemo(() => {
    return getDataSourceSrv()
      .getList({ type: DATASOURCE_TYPE })
      .map((ds) => ({ label: ds.name, value: ds.uid }));
  }, []);

  const [selectedDs, setSelectedDs] = useState<SelectableValue<string>>(
    datasourceOptions.length > 0 ? datasourceOptions[0] : { label: '', value: '' }
  );
  const [stations, setStations] = useState<Station[]>([]);
  const [rawInfo, setRawInfo] = useState<StationInfo[]>([]);
  const [rawStatus, setRawStatus] = useState<StationStatus[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedStation, setSelectedStation] = useState<Station | null>(null);
  const [llmResponse, setLlmResponse] = useState<string | null>(null);
  const [llmLoading, setLlmLoading] = useState(false);
  const [llmError, setLlmError] = useState<string | null>(null);

  const askAboutStation = useCallback(async (station: Station) => {
    setLlmLoading(true);
    setLlmError(null);
    setLlmResponse(null);
    try {
      const isEnabled = await llm.enabled();
      if (!isEnabled) {
        setLlmError('Grafana LLM plugin is not enabled. Please configure the grafana-llm-app plugin.');
        return;
      }

      const response = await llm.chatCompletions({
        model: llm.Model.LARGE,
        messages: [
          {
            role: 'system',
            content:
              'You are a helpful assistant that provides information about bike-sharing stations. ' +
              'When asked about a station, provide practical information about the bike-sharing service: ' +
              'how to rent and return bikes, and any tips relevant to the station data provided. ' +
              'Keep answers concise (3-5 sentences).',
          },
          {
            role: 'user',
            content:
              `Tell me about this bike-sharing station and what I need to know to use it:\n` +
              `Name: ${station.name}\n` +
              `Address: ${station.address || 'N/A'}\n` +
              `Capacity: ${station.capacity} docks\n` +
              `Available bikes: ${station.num_bikes_available ?? 'N/A'}\n` +
              `Available docks: ${station.num_docks_available ?? 'N/A'}\n` +
              `Status: ${station.status ?? 'Unknown'}`,
          },
        ],
      });

      const content = response.choices?.[0]?.message?.content;
      setLlmResponse(content ?? 'No response received.');
    } catch (err: any) {
      setLlmError(err?.message || 'Failed to get AI response');
    } finally {
      setLlmLoading(false);
    }
  }, []);

  const handleSelectStation = useCallback((station: Station) => {
    setSelectedStation(station);
    setLlmResponse(null);
    setLlmError(null);
    setLlmLoading(false);
  }, []);

  const fetchStations = useCallback(async (uid: string) => {
    setLoading(true);
    setError(null);
    try {
      const [infoResponse, statusResponse] = await Promise.all([
        queryDatasource(uid, 'station_information'),
        queryDatasource(uid, 'station_status'),
      ]);

      const infoRows = parseFrameToRows<StationInfo>(infoResponse);
      const statusRows = parseFrameToRows<StationStatus>(statusResponse);

      setRawInfo(infoRows);
      setRawStatus(statusRows);

      const statusByStationId = new Map<string, StationStatus>();
      for (const s of statusRows) {
        statusByStationId.set(s.station_id, s);
      }

      const merged: Station[] = infoRows.map((info) => {
        const status = statusByStationId.get(info.station_id);
        return {
          ...info,
          num_bikes_available: status?.num_bikes_available,
          num_docks_available: status?.num_docks_available,
          status: status?.status,
        };
      });

      setStations(merged);
    } catch (err: any) {
      setError(err?.message || 'Failed to fetch station data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedDs?.value) {
      fetchStations(selectedDs.value);
    }
  }, [selectedDs, fetchStations]);

  const stats = useMemo(() => {
    if (rawInfo.length === 0 || rawStatus.length === 0) {
      return null;
    }
    return computeStats(rawInfo, rawStatus);
  }, [rawInfo, rawStatus]);

  const mapCenter = useMemo(() => {
    if (stations.length === 0) {
      return DEFAULT_CENTER;
    }
    const avgLat = stations.reduce((sum, s) => sum + s.lat, 0) / stations.length;
    const avgLon = stations.reduce((sum, s) => sum + s.lon, 0) / stations.length;
    return { latitude: avgLat, longitude: avgLon };
  }, [stations]);

  return (
    <PluginPage>
      <div className={styles.container}>
        <InlineField label="Bicing Data Source" labelWidth={20} grow>
          <Select
            options={datasourceOptions}
            value={selectedDs}
            onChange={setSelectedDs}
            placeholder="Select a Bicing data source"
            noOptionsMessage="No Bicing data sources configured"
          />
        </InlineField>

        {datasourceOptions.length === 0 && (
          <Alert severity="warning" title="No data source found">
            No Bicing data source instance was found. Please configure an aiworkshop-bcapi-datasource instance first.
          </Alert>
        )}

        {error && (
          <Alert severity="error" title="Error loading stations">
            {error}
          </Alert>
        )}

        {loading && <LoadingPlaceholder text="Loading stations..." />}

        {!loading && stats && (
          <div className={styles.statsContainer}>
            <div className={styles.statsSection}>
              <h4 className={styles.sectionTitle}>Fleet Statistics</h4>
              <div className={styles.statsGrid}>
                <StatCard label="Total Bikes Available" value={stats.totalBikesAvailable} color="#73bf69" styles={styles} />
                <StatCard label="Mechanical Bikes" value={stats.mechanicalBikes} color="#5794f2" styles={styles} />
                <StatCard label="Electric Bikes" value={stats.eBikes} color="#5794f2" styles={styles} />
                <StatCard label="Mechanical Share" value={stats.mechanicalPct} suffix="%" color="#8ab8ff" styles={styles} />
                <StatCard label="E-Bike Share" value={stats.eBikePct} suffix="%" color="#8ab8ff" styles={styles} />
                {stats.unclassifiedBikes > 0 && (
                  <StatCard label="Unclassified Bikes" value={stats.unclassifiedBikes} color="#888" styles={styles} />
                )}
                <StatCard label="Bikes In Use" value={stats.bikesInUse} color="#b877d9" styles={styles} />
                <StatCard label="Bikes Out of Service" value={stats.bikesDisabled} color="#ff9830" styles={styles} />
                <StatCard label="Fleet Availability" value={stats.availabilityRate} suffix="%" color="#73bf69" styles={styles} />
              </div>
            </div>

            <div className={styles.statsSection}>
              <h4 className={styles.sectionTitle}>Infrastructure</h4>
              <div className={styles.statsGrid}>
                <StatCard label="Total Docking Capacity" value={stats.totalCapacity} color="#5794f2" styles={styles} />
                <StatCard label="Docks Available" value={stats.docksAvailable} color="#73bf69" styles={styles} />
                <StatCard label="Docks Out of Service" value={stats.docksDisabled} color="#ff9830" styles={styles} />
                <StatCard label="Dock Utilization" value={stats.dockUtilization} suffix="%" color="#b877d9" styles={styles} />
                <StatCard label="Charging Stations" value={stats.chargingStations} color="#5794f2" styles={styles} />
                <StatCard label="Charging Station Share" value={stats.chargingStationPct} suffix="%" color="#8ab8ff" styles={styles} />
              </div>
            </div>

            <div className={styles.statsSection}>
              <h4 className={styles.sectionTitle}>Station Network</h4>
              <div className={styles.statsGrid}>
                <StatCard label="Total Stations" value={stats.totalStations} color="#5794f2" styles={styles} />
                <StatCard label="Stations In Service" value={stats.inService} color="#73bf69" styles={styles} />
                <StatCard label="Stations Out of Service" value={stats.outOfService} color="#e02f44" styles={styles} />
                <StatCard label="Empty Stations" value={stats.emptyStations} color="#ff9830" styles={styles} />
                <StatCard label="Full Stations" value={stats.fullStations} color="#ff9830" styles={styles} />
                <StatCard label="Avg Station Capacity" value={stats.avgCapacity} color="#8ab8ff" styles={styles} />
              </div>
            </div>
          </div>
        )}

        {!loading && stations.length > 0 && (
          <div className={styles.mapRow}>
          <div className={styles.mapWrapper}>
            <MapGL
              key={`${mapCenter.latitude}-${mapCenter.longitude}`}
              initialViewState={{
                ...mapCenter,
                zoom: 13,
              }}
              style={{ width: '100%', height: '100%' }}
              mapStyle={mapStyle}
            >
              {stations.map((station) => (
                <Marker
                  key={station.station_id}
                  latitude={station.lat}
                  longitude={station.lon}
                  anchor="center"
                  onClick={(e) => {
                    e.originalEvent.stopPropagation();
                    handleSelectStation(station);
                  }}
                >
                  <div
                    className={styles.marker}
                    style={{
                      backgroundColor: markerColor(station.num_bikes_available, station.capacity),
                      width: `${markerSize(station.capacity)}px`,
                      height: `${markerSize(station.capacity)}px`,
                    }}
                  />
                </Marker>
              ))}

              {selectedStation && (
                <Popup
                  latitude={selectedStation.lat}
                  longitude={selectedStation.lon}
                  anchor="bottom"
                  onClose={() => setSelectedStation(null)}
                  closeOnClick={false}
                  className={styles.popup}
                  maxWidth="360px"
                >
                  <div className={styles.popupContent}>
                    <div className={styles.popupTitle}>{selectedStation.name}</div>
                    <table className={styles.popupTable}>
                      <tbody>
                        <tr>
                          <td className={styles.popupLabel}>Address</td>
                          <td>{selectedStation.address || 'N/A'}</td>
                        </tr>
                        <tr>
                          <td className={styles.popupLabel}>Capacity</td>
                          <td>{selectedStation.capacity} docks</td>
                        </tr>
                        <tr>
                          <td className={styles.popupLabel}>Bikes</td>
                          <td>{selectedStation.num_bikes_available ?? 'N/A'}</td>
                        </tr>
                        <tr>
                          <td className={styles.popupLabel}>Docks</td>
                          <td>{selectedStation.num_docks_available ?? 'N/A'}</td>
                        </tr>
                        <tr>
                          <td className={styles.popupLabel}>Status</td>
                          <td>{selectedStation.status ?? 'Unknown'}</td>
                        </tr>
                      </tbody>
                    </table>

                    <div className={styles.llmSection}>
                      {!llmResponse && !llmLoading && !llmError && (
                        <Button
                          size="sm"
                          variant="secondary"
                          fullWidth
                          onClick={() => askAboutStation(selectedStation)}
                        >
                          Ask AI about this station
                        </Button>
                      )}

                      {llmLoading && (
                        <div className={styles.llmLoading}>
                          <Spinner size="sm" /> Asking AI...
                        </div>
                      )}

                      {llmError && (
                        <div className={styles.llmError}>{llmError}</div>
                      )}

                      {llmResponse && (
                        <div className={styles.llmResponse}>{llmResponse}</div>
                      )}
                    </div>
                  </div>
                </Popup>
              )}
            </MapGL>
          </div>
          <LandmarkChat stations={stations} />
          </div>
        )}

        {!loading && !error && stations.length === 0 && selectedDs?.value && (
          <div className={styles.emptyState}>No stations found.</div>
        )}
      </div>
    </PluginPage>
  );
}

export default MapPage;

const getStyles = (theme: GrafanaTheme2) => ({
  container: css({
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(2),
    height: '100%',
  }),
  mapRow: css({
    display: 'flex',
    gap: theme.spacing(2),
    minHeight: '600px',
  }),
  mapWrapper: css({
    flex: 1,
    minHeight: '600px',
    borderRadius: theme.shape.radius.default,
    overflow: 'hidden',
    border: `1px solid ${theme.colors.border.weak}`,
  }),
  marker: css({
    borderRadius: '50%',
    border: '2px solid white',
    cursor: 'pointer',
    boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
    transition: 'transform 0.15s ease',
    '&:hover': {
      transform: 'scale(1.3)',
    },
  }),
  popup: css({
    '& .maplibregl-popup-content': {
      borderRadius: theme.shape.radius.default,
      padding: 0,
      boxShadow: theme.shadows.z3,
    },
  }),
  popupContent: css({
    padding: theme.spacing(1.5),
    minWidth: '220px',
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  popupTitle: css({
    fontWeight: theme.typography.fontWeightBold,
    fontSize: theme.typography.body.fontSize,
    marginBottom: theme.spacing(1),
    borderBottom: `1px solid ${theme.colors.border.weak}`,
    paddingBottom: theme.spacing(0.5),
  }),
  popupTable: css({
    width: '100%',
    borderSpacing: `0 ${theme.spacing(0.25)}`,
  }),
  popupLabel: css({
    color: theme.colors.text.secondary,
    paddingRight: theme.spacing(1.5),
    whiteSpace: 'nowrap',
    fontWeight: theme.typography.fontWeightMedium,
  }),
  llmSection: css({
    marginTop: theme.spacing(1.5),
    borderTop: `1px solid ${theme.colors.border.weak}`,
    paddingTop: theme.spacing(1),
  }),
  llmLoading: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  llmError: css({
    color: theme.colors.error.text,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  llmResponse: css({
    fontSize: theme.typography.bodySmall.fontSize,
    lineHeight: theme.typography.body.lineHeight,
    color: theme.colors.text.primary,
    whiteSpace: 'pre-wrap',
  }),
  statsContainer: css({
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(2),
  }),
  statsSection: css({
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(1),
  }),
  sectionTitle: css({
    margin: 0,
    fontSize: theme.typography.h5.fontSize,
    fontWeight: theme.typography.fontWeightMedium,
    color: theme.colors.text.primary,
  }),
  statsGrid: css({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))',
    gap: theme.spacing(1),
  }),
  statCard: css({
    background: theme.colors.background.secondary,
    border: `1px solid ${theme.colors.border.weak}`,
    borderLeft: '3px solid',
    borderRadius: theme.shape.radius.default,
    padding: `${theme.spacing(1)} ${theme.spacing(1.5)}`,
  }),
  statLabel: css({
    fontSize: theme.typography.bodySmall.fontSize,
    color: theme.colors.text.secondary,
    marginBottom: theme.spacing(0.25),
  }),
  statValue: css({
    fontSize: theme.typography.h4.fontSize,
    fontWeight: theme.typography.fontWeightBold,
    color: theme.colors.text.primary,
    lineHeight: 1.2,
  }),
  statSuffix: css({
    fontSize: theme.typography.body.fontSize,
    fontWeight: theme.typography.fontWeightRegular,
    color: theme.colors.text.secondary,
    marginLeft: theme.spacing(0.25),
  }),
  emptyState: css({
    textAlign: 'center',
    padding: theme.spacing(4),
    color: theme.colors.text.secondary,
  }),
});
