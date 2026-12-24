type StatusEnv = {
  HEALTH_STATE: { getByName(name: string): { fetch(request: Request): Promise<Response> } };
  STATUSPAGE_PUBLISH?: string;
  STATUSPAGE_ORIGIN?: string;
  STATUSPAGE_PAGE_ID?: string;
  STATUSPAGE_COMPONENT_ID?: string;
  STATUSPAGE_API_TOKEN?: string;
};

type Observation = 'healthy' | 'failed';

type HealthRecord = {
  outcome: Observation;
  count: number;
  lastSeen: number;
  published?: Observation;
  lastAttempt?: number;
};

type HealthObjectState = {
  storage: {
    get<T>(key: string): Promise<T | undefined>;
    put<T>(key: string, value: T): Promise<void>;
  };
  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
};

const OBSERVATION_WINDOW_MS = 5 * 60 * 1000;
const RETRY_INTERVAL_MS = 60 * 1000;
const STATUSPAGE_SUMMARY_TIMEOUT_MS = 15 * 1000;

type StatuspageSummary = {
  components: { id: string; status: string }[];
  incidents: { status: string }[];
  scheduled_maintenances: { status: string }[];
};

async function readObservation(request: Request): Promise<Observation | null> {
  if (request.method !== 'POST' || new URL(request.url).pathname !== '/observations') return null;
  const value = await request.text();
  return value === 'healthy' || value === 'failed' ? value : null;
}

async function publishStatus(env: StatusEnv, outcome: Observation): Promise<boolean> {
  const { STATUSPAGE_ORIGIN: origin, STATUSPAGE_PAGE_ID: pageId, STATUSPAGE_COMPONENT_ID: id } = env;
  if (!origin || !pageId || !id || !env.STATUSPAGE_API_TOKEN) throw new Error('Statuspage credentials are missing');

  const response = await fetch(new URL('/api/v2/summary.json', origin), {
    cache: 'no-store',
    signal: AbortSignal.timeout(STATUSPAGE_SUMMARY_TIMEOUT_MS),
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`Statuspage summary returned HTTP ${response.status}`);
  const summary = (await response.json()) as StatuspageSummary;
  const component = summary.components.find((entry) => entry.id === id);
  if (!component) throw new Error('Statuspage component was not found');

  // Leave incident and maintenance updates to the operator while they are active.
  if (summary.incidents.some((incident) => !['resolved', 'postmortem'].includes(incident.status))) return false;
  if (summary.scheduled_maintenances.some(({ status }) => ['in_progress', 'verifying'].includes(status))) return false;

  const status = outcome === 'healthy' ? 'operational' : 'partial_outage';
  const previous = outcome === 'healthy' ? 'partial_outage' : 'operational';
  if (component.status === status) {
    console.info({ event: 'StatuspageAlreadyCurrent', status });
    return true;
  }
  if (component.status !== previous) return false;

  const updated = await fetch(
    `https://api.statuspage.io/v1/pages/${encodeURIComponent(pageId)}/components/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: { Authorization: `OAuth ${env.STATUSPAGE_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ component: { status } }),
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    },
  );
  await updated.body?.cancel();
  if (!updated.ok) throw new Error(`Statuspage update returned HTTP ${updated.status}`);
  console.info({ event: 'StatuspageUpdate', status });
  return true;
}

export class HealthState {
  constructor(
    private readonly state: HealthObjectState,
    private readonly env: StatusEnv,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const outcome = await readObservation(request);
    if (!outcome) return new Response(null, { status: 400 });
    await this.state.blockConcurrencyWhile(async () => {
      const { storage } = this.state;
      const now = Date.now();
      const previous = await storage.get<HealthRecord>('health');
      const consecutive = previous?.outcome === outcome && now - previous.lastSeen <= OBSERVATION_WINDOW_MS;
      const record: HealthRecord = {
        ...previous,
        outcome,
        count: consecutive ? Math.min(2, previous.count + 1) : 1,
        lastSeen: now,
      };
      const recentlyAttempted = record.lastAttempt !== undefined && now - record.lastAttempt < RETRY_INTERVAL_MS;
      if (
        this.env.STATUSPAGE_PUBLISH === 'true' &&
        record.count === 2 &&
        record.published !== outcome &&
        !recentlyAttempted
      ) {
        record.lastAttempt = now;
        await storage.put('health', record);
        try {
          if (await publishStatus(this.env, outcome)) record.published = outcome;
        } catch (error) {
          console.error('Could not update Statuspage', error);
          return;
        }
      }
      await storage.put('health', record);
    });
    return new Response(null, { status: 204 });
  }
}

export default {
  async fetch(request: Request, env: StatusEnv): Promise<Response> {
    const outcome = await readObservation(request);
    if (!outcome) return new Response(null, { status: 400 });
    const publishing = env.STATUSPAGE_PUBLISH === 'true';
    console.info({ event: 'StatusObservation', outcome, publishing });
    const name = env.STATUSPAGE_COMPONENT_ID ? `statuspage:${env.STATUSPAGE_COMPONENT_ID}` : 'statuspage';
    return env.HEALTH_STATE.getByName(name).fetch(new Request(request.url, { method: 'POST', body: outcome }));
  },
};
