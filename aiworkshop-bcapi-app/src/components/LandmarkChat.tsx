import React, { useState, useCallback, useRef, useEffect } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2, Input, Button, Spinner } from '@grafana/ui';
import { llm } from '@grafana/llm';

interface Station {
  station_id: string;
  name: string;
  lat: number;
  lon: number;
  capacity: number;
  address: string;
  num_bikes_available?: number;
  num_docks_available?: number;
  num_ebike_available?: number;
  num_mechanical_available?: number;
  status?: string;
  is_charging_station: number;
}

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface LandmarkChatProps {
  stations: Station[];
}

const TOOLS: llm.Tool[] = [
  {
    type: 'function' as const,
    function: {
      name: 'geocode_place',
      description:
        'Resolve a place name or landmark to geographic coordinates. ' +
        'Use this when the user mentions a place, landmark, street, or neighborhood.',
      parameters: {
        type: 'object',
        properties: {
          place_name: {
            type: 'string',
            description: 'The place name to geocode, e.g. "Sagrada Familia" or "Mont-Royal"',
          },
        },
        required: ['place_name'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'find_nearby_stations',
      description:
        'Find bike-sharing stations near given coordinates. Returns the closest stations with real-time availability.',
      parameters: {
        type: 'object',
        properties: {
          latitude: { type: 'number', description: 'Latitude of the location' },
          longitude: { type: 'number', description: 'Longitude of the location' },
          radius_meters: {
            type: 'number',
            description: 'Search radius in meters (default 500)',
          },
        },
        required: ['latitude', 'longitude'],
      },
    },
  },
];

function haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function geocodePlace(placeName: string): Promise<string> {
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(placeName)}&format=json&limit=1`;
  const response = await fetch(url, {
    headers: { 'User-Agent': 'GrafanaBicingPlugin/1.0' },
  });
  const data = await response.json();
  if (!data.length) {
    return JSON.stringify({ error: `Could not find location: ${placeName}` });
  }
  return JSON.stringify({
    name: data[0].display_name,
    latitude: parseFloat(data[0].lat),
    longitude: parseFloat(data[0].lon),
  });
}

function findNearbyStations(
  stations: Station[],
  lat: number,
  lon: number,
  radiusMeters: number = 500
): string {
  const nearby = stations
    .map((s) => ({
      name: s.name,
      address: s.address,
      distance_m: Math.round(haversineDistance(lat, lon, s.lat, s.lon)),
      bikes_available: s.num_bikes_available ?? 0,
      mechanical: s.num_mechanical_available ?? 0,
      ebikes: s.num_ebike_available ?? 0,
      docks_available: s.num_docks_available ?? 0,
      capacity: s.capacity,
      charging: s.is_charging_station === 1,
      status: s.status ?? 'UNKNOWN',
    }))
    .filter((s) => s.distance_m <= radiusMeters)
    .sort((a, b) => a.distance_m - b.distance_m)
    .slice(0, 10);

  if (!nearby.length) {
    return JSON.stringify({ message: `No stations found within ${radiusMeters}m. Try a larger radius.` });
  }
  return JSON.stringify(nearby);
}

async function executeToolCall(
  toolCall: { function: { name: string; arguments: string } },
  stations: Station[]
): Promise<string> {
  const args = JSON.parse(toolCall.function.arguments);
  switch (toolCall.function.name) {
    case 'geocode_place':
      return geocodePlace(args.place_name);
    case 'find_nearby_stations':
      return findNearbyStations(stations, args.latitude, args.longitude, args.radius_meters);
    default:
      return JSON.stringify({ error: `Unknown tool: ${toolCall.function.name}` });
  }
}

const SYSTEM_MESSAGE: llm.Message = {
  role: 'system',
  content:
    'You are a helpful bike-sharing assistant. Users ask about stations near landmarks or places. ' +
    'Use the geocode_place tool to resolve place names to coordinates, then use find_nearby_stations to find stations. ' +
    'Always provide practical information: station names, distances, bike availability. Be concise (3-5 sentences). ' +
    'If a station has e-bikes, mention it. Mention if stations are empty or full.',
};

export function LandmarkChat({ stations }: LandmarkChatProps) {
  const styles = useStyles2(getStyles);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const sendMessage = useCallback(
    async (userMessage: string) => {
      if (!userMessage.trim() || isLoading) {
        return;
      }

      const newUserMsg: ChatMessage = { role: 'user', content: userMessage };
      setMessages((prev) => [...prev, newUserMsg]);
      setInput('');
      setIsLoading(true);

      try {
        const isEnabled = await llm.enabled();
        if (!isEnabled) {
          setMessages((prev) => [
            ...prev,
            { role: 'assistant', content: 'Grafana LLM plugin is not enabled. Please configure it first.' },
          ]);
          return;
        }

        const llmMessages: llm.Message[] = [
          SYSTEM_MESSAGE,
          ...messages.map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content })),
          { role: 'user' as const, content: userMessage },
        ];

        let response = await llm.chatCompletions({
          model: llm.Model.LARGE,
          messages: llmMessages,
          tools: TOOLS,
        });

        let assistantMessage = response.choices?.[0]?.message;
        let iterations = 0;

        while (assistantMessage?.tool_calls?.length && iterations < 5) {
          iterations++;
          llmMessages.push(assistantMessage as llm.Message);

          for (const toolCall of assistantMessage.tool_calls) {
            const result = await executeToolCall(toolCall, stations);
            llmMessages.push({
              role: 'tool' as any,
              content: result,
              tool_call_id: toolCall.id,
            } as any);
          }

          response = await llm.chatCompletions({
            model: llm.Model.LARGE,
            messages: llmMessages,
            tools: TOOLS,
          });
          assistantMessage = response.choices?.[0]?.message;
        }

        const content = assistantMessage?.content ?? 'I could not generate a response.';
        setMessages((prev) => [...prev, { role: 'assistant', content }]);
      } catch (err: any) {
        setMessages((prev) => [...prev, { role: 'assistant', content: `Error: ${err?.message || 'Unknown error'}` }]);
      } finally {
        setIsLoading(false);
      }
    },
    [messages, isLoading, stations]
  );

  return (
    <div className={styles.chatContainer}>
      <div className={styles.chatHeader}>Landmark Station Chat</div>
      <div className={styles.chatMessages}>
        {messages.length === 0 && (
          <div className={styles.chatPlaceholder}>
            Ask about stations near landmarks, e.g. &quot;Are there bike stations near the Sagrada Família?&quot; or &quot;Stations near Mont-Royal?&quot;
          </div>
        )}
        {messages.map((msg, i) => (
          <div key={i} className={msg.role === 'user' ? styles.userMessage : styles.assistantMessage}>
            {msg.content}
          </div>
        ))}
        {isLoading && (
          <div className={styles.loadingMessage}>
            <Spinner size="sm" /> Looking up stations...
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>
      <div className={styles.chatInputRow}>
        <Input
          placeholder="Ask about stations near a place..."
          value={input}
          onChange={(e) => setInput(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              sendMessage(input);
            }
          }}
        />
        <Button variant="primary" size="md" disabled={!input.trim() || isLoading} onClick={() => sendMessage(input)}>
          Send
        </Button>
      </div>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  chatContainer: css({
    display: 'flex',
    flexDirection: 'column',
    width: '350px',
    flexShrink: 0,
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.default,
    background: theme.colors.background.primary,
    overflow: 'hidden',
  }),
  chatHeader: css({
    padding: `${theme.spacing(1)} ${theme.spacing(1.5)}`,
    fontWeight: theme.typography.fontWeightBold,
    borderBottom: `1px solid ${theme.colors.border.weak}`,
    background: theme.colors.background.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  chatMessages: css({
    flex: 1,
    overflowY: 'auto',
    padding: theme.spacing(1),
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(1),
    minHeight: '300px',
    maxHeight: '500px',
  }),
  chatPlaceholder: css({
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
    textAlign: 'center',
    padding: theme.spacing(2),
  }),
  userMessage: css({
    alignSelf: 'flex-end',
    background: theme.colors.primary.main,
    color: theme.colors.primary.contrastText,
    padding: `${theme.spacing(0.75)} ${theme.spacing(1.5)}`,
    borderRadius: `${theme.shape.radius.default} ${theme.shape.radius.default} 0 ${theme.shape.radius.default}`,
    maxWidth: '85%',
    fontSize: theme.typography.bodySmall.fontSize,
    wordBreak: 'break-word',
  }),
  assistantMessage: css({
    alignSelf: 'flex-start',
    background: theme.colors.background.secondary,
    padding: `${theme.spacing(0.75)} ${theme.spacing(1.5)}`,
    borderRadius: `${theme.shape.radius.default} ${theme.shape.radius.default} ${theme.shape.radius.default} 0`,
    maxWidth: '85%',
    fontSize: theme.typography.bodySmall.fontSize,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  }),
  loadingMessage: css({
    alignSelf: 'flex-start',
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(0.5),
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  chatInputRow: css({
    display: 'flex',
    gap: theme.spacing(0.5),
    padding: theme.spacing(1),
    borderTop: `1px solid ${theme.colors.border.weak}`,
  }),
});
