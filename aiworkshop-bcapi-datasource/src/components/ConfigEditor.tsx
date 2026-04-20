import React, { ChangeEvent } from 'react';
import { InlineField, Input, SecretInput } from '@grafana/ui';
import { DataSourcePluginOptionsEditorProps } from '@grafana/data';
import { MyDataSourceOptions, MySecureJsonData } from '../types';

interface Props extends DataSourcePluginOptionsEditorProps<MyDataSourceOptions, MySecureJsonData> {}

export function ConfigEditor(props: Props) {
  const { onOptionsChange, options } = props;
  const { jsonData, secureJsonFields, secureJsonData } = options;

  const onGbfsUrlChange = (event: ChangeEvent<HTMLInputElement>) => {
    onOptionsChange({
      ...options,
      jsonData: {
        ...jsonData,
        gbfsUrl: event.target.value,
      },
    });
  };

  const onApiUrlChange = (event: ChangeEvent<HTMLInputElement>) => {
    onOptionsChange({
      ...options,
      jsonData: {
        ...jsonData,
        apiUrl: event.target.value,
      },
    });
  };

  const onUrlSuffixChange = (event: ChangeEvent<HTMLInputElement>) => {
    onOptionsChange({
      ...options,
      jsonData: {
        ...jsonData,
        urlSuffix: event.target.value,
      },
    });
  };

  const onAPIKeyChange = (event: ChangeEvent<HTMLInputElement>) => {
    onOptionsChange({
      ...options,
      secureJsonData: {
        apiKey: event.target.value,
      },
    });
  };

  const onResetAPIKey = () => {
    onOptionsChange({
      ...options,
      secureJsonFields: {
        ...options.secureJsonFields,
        apiKey: false,
      },
      secureJsonData: {
        ...options.secureJsonData,
        apiKey: '',
      },
    });
  };

  return (
    <>
      <InlineField label="GBFS URL" labelWidth={14} interactive tooltip={'GBFS discovery URL (e.g. https://gbfs.velobixi.com/gbfs/2-2/gbfs.json). Feed URLs are auto-discovered.'}>
        <Input
          id="config-editor-gbfs-url"
          onChange={onGbfsUrlChange}
          value={jsonData.gbfsUrl}
          placeholder="https://example.com/gbfs.json"
          width={40}
        />
      </InlineField>
      <InlineField label="API URL" labelWidth={14} interactive tooltip={'Base URL for non-GBFS APIs. Ignored when GBFS URL is set.'}>
        <Input
          id="config-editor-api-url"
          onChange={onApiUrlChange}
          value={jsonData.apiUrl}
          placeholder="https://cc-workshop-proxy.grafana.fun/bcapi/"
          width={40}
        />
      </InlineField>
      <InlineField label="URL Suffix" labelWidth={14} interactive tooltip={'Suffix appended to endpoint paths (e.g. .json for GBFS APIs)'}>
        <Input
          id="config-editor-url-suffix"
          onChange={onUrlSuffixChange}
          value={jsonData.urlSuffix}
          placeholder=""
          width={40}
        />
      </InlineField>
      <InlineField label="API Key" labelWidth={14} interactive tooltip={'Secure json field (backend only). Leave empty for public APIs.'}>
        <SecretInput
          id="config-editor-api-key"
          isConfigured={secureJsonFields.apiKey}
          value={secureJsonData?.apiKey}
          placeholder="Enter your API key (optional)"
          width={40}
          onReset={onResetAPIKey}
          onChange={onAPIKeyChange}
        />
      </InlineField>
    </>
  );
}
