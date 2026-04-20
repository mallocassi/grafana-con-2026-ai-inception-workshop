import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, SelectableValue } from '@grafana/data';
import { Select, useStyles2, Tooltip, LoadingPlaceholder, Alert, InlineField, Badge, Input, Checkbox, Button, Spinner } from '@grafana/ui';
import { PluginPage, getDataSourceSrv, getBackendSrv } from '@grafana/runtime';
import { llm } from '@grafana/llm';

const DATASOURCE_TYPE = 'aiworkshop-bcapi-datasource';
const PAGE_SIZE = 50;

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
  num_ebike_available?: number;
  num_mechanical_available?: number;
  status?: string;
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

function StationTooltipContent({ station, styles }: { station: Station; styles: ReturnType<typeof getStyles> }) {
  return (
    <div className={styles.tooltip}>
      <div className={styles.tooltipTitle}>{station.name}</div>
      <table className={styles.tooltipTable}>
        <tbody>
          <tr>
            <td className={styles.tooltipLabel}>Address</td>
            <td>{station.address || 'N/A'}</td>
          </tr>
          <tr>
            <td className={styles.tooltipLabel}>Capacity</td>
            <td>{station.capacity} docks</td>
          </tr>
          <tr>
            <td className={styles.tooltipLabel}>Mechanical Bikes</td>
            <td>{station.num_mechanical_available ?? 'N/A'}</td>
          </tr>
          <tr>
            <td className={styles.tooltipLabel}>E-Bikes</td>
            <td>{station.num_ebike_available ?? 'N/A'}</td>
          </tr>
          <tr>
            <td className={styles.tooltipLabel}>Available Docks</td>
            <td>{station.num_docks_available ?? 'N/A'}</td>
          </tr>
          <tr>
            <td className={styles.tooltipLabel}>Coordinates</td>
            <td>
              {station.lat?.toFixed(4)}, {station.lon?.toFixed(4)}
            </td>
          </tr>
          <tr>
            <td className={styles.tooltipLabel}>Status</td>
            <td>{station.status ?? 'Unknown'}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function StationsPage() {
  const styles = useStyles2(getStyles);

  const datasourceOptions = useMemo(() => {
    return getDataSourceSrv()
      .getList({ type: DATASOURCE_TYPE })
      .map((ds) => ({ label: ds.name, value: ds.uid }));
  }, []);

  const [selectedDs, setSelectedDs] = useState<SelectableValue<string>>(
    datasourceOptions.length > 0 ? datasourceOptions[0] : { label: '', value: '' }
  );
  const [stations, setStations] = useState<Station[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterBikesAvailable, setFilterBikesAvailable] = useState(false);
  const [filterEBikeStations, setFilterEBikeStations] = useState(false);
  const [filterInService, setFilterInService] = useState(false);
  const [page, setPage] = useState(1);
  const [nlQuery, setNlQuery] = useState('');
  const [nlResponse, setNlResponse] = useState<string | null>(null);
  const [nlLoading, setNlLoading] = useState(false);
  const [nlError, setNlError] = useState<string | null>(null);

  const askAboutData = useCallback(
    async (question: string, stationData: Station[]) => {
      setNlLoading(true);
      setNlError(null);
      setNlResponse(null);
      try {
        const isEnabled = await llm.enabled();
        if (!isEnabled) {
          setNlError('Grafana LLM plugin is not enabled. Please configure the grafana-llm-app plugin.');
          return;
        }

        const summary = stationData.slice(0, 100).map((s) => ({
          name: s.name,
          bikes: s.num_bikes_available,
          mechanical: s.num_mechanical_available,
          ebikes: s.num_ebike_available,
          docks: s.num_docks_available,
          capacity: s.capacity,
          charging: s.is_charging_station === 1,
          status: s.status,
        }));

        const totalStations = stationData.length;
        const totalBikes = stationData.reduce((sum, s) => sum + (s.num_bikes_available ?? 0), 0);
        const totalEbikes = stationData.reduce((sum, s) => sum + (s.num_ebike_available ?? 0), 0);
        const totalMech = stationData.reduce((sum, s) => sum + (s.num_mechanical_available ?? 0), 0);
        const emptyCount = stationData.filter((s) => s.num_bikes_available === 0).length;

        const response = await llm.chatCompletions({
          model: llm.Model.LARGE,
          messages: [
            {
              role: 'system',
              content:
                'You are a bike-sharing data analyst. Answer questions about station data concisely (3-5 sentences). ' +
                'You have access to the full station dataset summary below.',
            },
            {
              role: 'user',
              content:
                `Network summary: ${totalStations} stations, ${totalBikes} bikes available ` +
                `(${totalMech} mechanical, ${totalEbikes} e-bikes), ${emptyCount} empty stations.\n\n` +
                `Station sample (first 100):\n${JSON.stringify(summary)}\n\n` +
                `Question: ${question}`,
            },
          ],
        });

        const content = response.choices?.[0]?.message?.content;
        setNlResponse(content ?? 'No response received.');
      } catch (err: any) {
        setNlError(err?.message || 'Failed to get AI response');
      } finally {
        setNlLoading(false);
      }
    },
    []
  );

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
          num_ebike_available: status?.num_ebike_available,
          num_mechanical_available: status?.num_mechanical_available,
          status: status?.status,
        };
      });

      merged.sort((a, b) => a.name.localeCompare(b.name));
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

  const filteredStations = useMemo(() => {
    let result = stations;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      result = result.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          (s.address && s.address.toLowerCase().includes(q))
      );
    }
    if (filterBikesAvailable) {
      result = result.filter((s) => s.num_bikes_available != null && s.num_bikes_available > 0);
    }
    if (filterEBikeStations) {
      result = result.filter((s) => s.is_charging_station === 1);
    }
    if (filterInService) {
      result = result.filter((s) => s.status === 'IN_SERVICE');
    }
    return result;
  }, [stations, searchQuery, filterBikesAvailable, filterEBikeStations, filterInService]);

  const totalPages = Math.ceil(filteredStations.length / PAGE_SIZE);
  const pagedStations = filteredStations.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  useEffect(() => {
    setPage(1);
  }, [searchQuery, filterBikesAvailable, filterEBikeStations, filterInService]);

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

        {!loading && stations.length > 0 && (
          <>
            <div className={styles.searchBar}>
              <Input
                placeholder="Search by station name or address..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.currentTarget.value)}
                prefix={<span>&#128269;</span>}
              />
            </div>

            <div className={styles.filters}>
              <Checkbox
                label="Bikes available"
                value={filterBikesAvailable}
                onChange={(e) => setFilterBikesAvailable(e.currentTarget.checked)}
              />
              <Checkbox
                label="E-bike stations"
                value={filterEBikeStations}
                onChange={(e) => setFilterEBikeStations(e.currentTarget.checked)}
              />
              <Checkbox
                label="In service only"
                value={filterInService}
                onChange={(e) => setFilterInService(e.currentTarget.checked)}
              />
              <span className={styles.resultCount}>
                {filteredStations.length} of {stations.length} stations
              </span>
            </div>

            <div className={styles.nlqSection}>
              <div className={styles.nlqInputRow}>
                <Input
                  placeholder="Ask about the data, e.g. 'which stations have the most e-bikes?'"
                  value={nlQuery}
                  onChange={(e) => setNlQuery(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && nlQuery.trim() && !nlLoading) {
                      askAboutData(nlQuery, stations);
                    }
                  }}
                />
                <Button
                  variant="primary"
                  size="md"
                  disabled={!nlQuery.trim() || nlLoading}
                  onClick={() => askAboutData(nlQuery, stations)}
                >
                  Ask AI
                </Button>
              </div>
              {nlLoading && (
                <div className={styles.nlqStatus}>
                  <Spinner size="sm" /> Analyzing station data...
                </div>
              )}
              {nlError && <div className={styles.nlqError}>{nlError}</div>}
              {nlResponse && <div className={styles.nlqResponse}>{nlResponse}</div>}
            </div>

            {pagedStations.length > 0 && (
              <div className={styles.stationList} role="list" aria-label="Bicing stations">
                {pagedStations.map((station) => (
                  <Tooltip
                    key={station.station_id}
                    content={<StationTooltipContent station={station} styles={styles} />}
                    placement="right"
                  >
                    <div className={styles.stationItem} role="listitem">
                      <span className={styles.stationName}>{station.name}</span>
                      <div className={styles.stationBadges}>
                        <Badge
                          text={`${station.num_bikes_available ?? '?'} bikes`}
                          color={station.num_bikes_available != null && station.num_bikes_available > 0 ? 'green' : 'red'}
                        />
                        <Badge
                          text={`${station.num_docks_available ?? '?'} docks`}
                          color={station.num_docks_available != null && station.num_docks_available > 0 ? 'blue' : 'orange'}
                        />
                        {station.is_charging_station === 1 && <Badge text="E-Bike" color="purple" />}
                      </div>
                    </div>
                  </Tooltip>
                ))}
              </div>
            )}

            {pagedStations.length === 0 && (
              <div className={styles.emptyState}>No stations match your search or filters.</div>
            )}

            {totalPages > 1 && (
              <div className={styles.pagination}>
                <button
                  className={styles.pageButton}
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                >
                  Previous
                </button>
                <span className={styles.pageInfo}>
                  Page {page} of {totalPages}
                </span>
                <button
                  className={styles.pageButton}
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </button>
              </div>
            )}
          </>
        )}

        {!loading && !error && stations.length === 0 && selectedDs?.value && (
          <div className={styles.emptyState}>No stations found.</div>
        )}
      </div>
    </PluginPage>
  );
}

export default StationsPage;

const getStyles = (theme: GrafanaTheme2) => ({
  container: css({
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(2),
  }),
  searchBar: css({
    maxWidth: '500px',
  }),
  filters: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(3),
    flexWrap: 'wrap',
  }),
  resultCount: css({
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
    marginLeft: 'auto',
  }),
  stationList: css({
    display: 'flex',
    flexDirection: 'column',
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.default,
    overflow: 'hidden',
  }),
  stationItem: css({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: `${theme.spacing(1.5)} ${theme.spacing(2)}`,
    borderBottom: `1px solid ${theme.colors.border.weak}`,
    cursor: 'pointer',
    transition: 'background-color 0.15s ease',
    '&:last-child': {
      borderBottom: 'none',
    },
    '&:hover': {
      backgroundColor: theme.colors.action.hover,
    },
  }),
  stationName: css({
    fontWeight: theme.typography.fontWeightMedium,
    color: theme.colors.text.primary,
  }),
  stationBadges: css({
    display: 'flex',
    gap: theme.spacing(1),
    flexShrink: 0,
  }),
  pagination: css({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing(2),
  }),
  pageButton: css({
    padding: `${theme.spacing(0.5)} ${theme.spacing(2)}`,
    border: `1px solid ${theme.colors.border.medium}`,
    borderRadius: theme.shape.radius.default,
    background: theme.colors.background.primary,
    color: theme.colors.text.primary,
    cursor: 'pointer',
    '&:disabled': {
      opacity: 0.5,
      cursor: 'not-allowed',
    },
    '&:hover:not(:disabled)': {
      background: theme.colors.action.hover,
    },
  }),
  pageInfo: css({
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  nlqSection: css({
    background: theme.colors.background.secondary,
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.default,
    padding: theme.spacing(2),
  }),
  nlqInputRow: css({
    display: 'flex',
    gap: theme.spacing(1),
  }),
  nlqStatus: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    marginTop: theme.spacing(1),
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  nlqError: css({
    marginTop: theme.spacing(1),
    color: theme.colors.error.text,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  nlqResponse: css({
    marginTop: theme.spacing(1),
    padding: theme.spacing(1.5),
    background: theme.colors.background.primary,
    borderRadius: theme.shape.radius.default,
    fontSize: theme.typography.body.fontSize,
    lineHeight: theme.typography.body.lineHeight,
    whiteSpace: 'pre-wrap',
  }),
  emptyState: css({
    textAlign: 'center',
    padding: theme.spacing(4),
    color: theme.colors.text.secondary,
  }),
  tooltip: css({
    padding: theme.spacing(1),
    minWidth: '250px',
  }),
  tooltipTitle: css({
    fontWeight: theme.typography.fontWeightBold,
    fontSize: theme.typography.h5.fontSize,
    marginBottom: theme.spacing(1),
    borderBottom: `1px solid ${theme.colors.border.weak}`,
    paddingBottom: theme.spacing(0.5),
  }),
  tooltipTable: css({
    width: '100%',
    borderSpacing: `0 ${theme.spacing(0.5)}`,
  }),
  tooltipLabel: css({
    color: theme.colors.text.secondary,
    paddingRight: theme.spacing(2),
    whiteSpace: 'nowrap',
    fontWeight: theme.typography.fontWeightMedium,
  }),
});
