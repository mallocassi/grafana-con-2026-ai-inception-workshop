import { DataSourceJsonData } from '@grafana/data';
import { DataQuery } from '@grafana/schema';

export interface MyQuery extends DataQuery {
  endpoint: 'station_status' | 'station_information';
  stationId?: string;
}

export const DEFAULT_QUERY: Partial<MyQuery> = {
  endpoint: 'station_status',
};

export interface MyDataSourceOptions extends DataSourceJsonData {
  apiUrl?: string;
  urlSuffix?: string;
  gbfsUrl?: string;
}

export interface MySecureJsonData {
  apiKey?: string;
}

export interface StationOption {
  label: string;
  value: string;
}
