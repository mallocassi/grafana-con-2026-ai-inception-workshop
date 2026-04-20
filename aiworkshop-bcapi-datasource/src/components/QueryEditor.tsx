import React, { useEffect, useState } from 'react';
import { InlineField, Select, Stack } from '@grafana/ui';
import { QueryEditorProps, SelectableValue } from '@grafana/data';
import { DataSource } from '../datasource';
import { MyDataSourceOptions, MyQuery, StationOption } from '../types';

type Props = QueryEditorProps<DataSource, MyQuery, MyDataSourceOptions>;

const endpointOptions: Array<SelectableValue<string>> = [
  { label: 'Station Status', value: 'station_status' },
  { label: 'Station Information', value: 'station_information' },
];

export function QueryEditor({ query, onChange, onRunQuery, datasource }: Props) {
  const [stations, setStations] = useState<Array<SelectableValue<string>>>([]);
  const [loadingStations, setLoadingStations] = useState(false);

  useEffect(() => {
    if (query.endpoint === 'station_information') {
      setLoadingStations(true);
      datasource
        .getResource<StationOption[]>('stations')
        .then((result) => {
          setStations(result.map((s) => ({ label: s.label, value: s.value })));
        })
        .catch(() => setStations([]))
        .finally(() => setLoadingStations(false));
    }
  }, [query.endpoint, datasource]);

  const onEndpointChange = (v: SelectableValue<string>) => {
    onChange({ ...query, endpoint: v.value as MyQuery['endpoint'], stationId: undefined });
    onRunQuery();
  };

  const onStationChange = (v: SelectableValue<string> | null) => {
    onChange({ ...query, stationId: v?.value });
    onRunQuery();
  };

  return (
    <Stack gap={0}>
      <InlineField label="Endpoint" labelWidth={16}>
        <Select
          inputId="query-editor-endpoint"
          options={endpointOptions}
          value={query.endpoint}
          onChange={onEndpointChange}
          width={30}
        />
      </InlineField>
      {query.endpoint === 'station_information' && (
        <InlineField label="Station" labelWidth={16}>
          <Select
            inputId="query-editor-station"
            options={stations}
            value={query.stationId}
            onChange={onStationChange}
            isClearable
            isLoading={loadingStations}
            placeholder="All stations"
            width={40}
          />
        </InlineField>
      )}
    </Stack>
  );
}
