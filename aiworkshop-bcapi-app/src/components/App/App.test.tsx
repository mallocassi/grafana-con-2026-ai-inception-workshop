import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { AppRootProps, PluginType } from '@grafana/data';
import { render, waitFor } from '@testing-library/react';
import App from './App';

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getDataSourceSrv: () => ({
    getList: () => [],
  }),
  getBackendSrv: () => ({
    post: jest.fn(),
  }),
}));

jest.mock('react-map-gl/maplibre', () => ({
  __esModule: true,
  default: () => null,
  Marker: () => null,
  Popup: () => null,
}));

jest.mock('maplibre-gl', () => ({
  Map: jest.fn(),
  NavigationControl: jest.fn(),
}));

jest.mock('@grafana/llm', () => ({
  llm: {
    enabled: jest.fn().mockResolvedValue(false),
    chatCompletions: jest.fn(),
    Model: { LARGE: 'large' },
  },
}));

describe('Components/App', () => {
  let props: AppRootProps;

  beforeEach(() => {
    jest.resetAllMocks();

    props = {
      basename: 'a/sample-app',
      meta: {
        id: 'sample-app',
        name: 'Sample App',
        type: PluginType.app,
        enabled: true,
        jsonData: {},
      },
      query: {},
      path: '',
      onNavChanged: jest.fn(),
    } as unknown as AppRootProps;
  });

  test('renders without an error', async () => {
    const { queryByText } = render(
      <MemoryRouter>
        <App {...props} />
      </MemoryRouter>
    );

    await waitFor(() => expect(queryByText(/No data source found/i)).toBeInTheDocument(), { timeout: 2000 });
  });
});
