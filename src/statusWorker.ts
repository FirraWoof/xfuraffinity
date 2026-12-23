type StatusEnv = {
  PROBE_ORIGIN: string;
  EMBED_PROBE_TOKEN?: string;
  STATUSPAGE_PUBLISH?: string;
  STATUSPAGE_ORIGIN?: string;
  STATUSPAGE_PAGE_ID?: string;
  STATUSPAGE_COMPONENT_ID?: string;
  STATUSPAGE_API_TOKEN?: string;
};

type ProbeResult = 'healthy' | 'failed' | 'unconfigured';

type StatuspageSummary = {
  components: { id: string; status: string }[];
  incidents: { status: string }[];
  scheduled_maintenances: { status: string }[];
};

async function probeEmbed(origin: string, token: string): Promise<ProbeResult> {
  try {
    const response = await fetch(new URL('/_probe/embed', origin), {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 404 || response.status === 503) {
      await response.body?.cancel();
      return 'unconfigured';
    }
    const body = (await response.json().catch(() => null)) as { status?: string } | null;
    return response.ok && body?.status === 'ok' ? 'healthy' : 'failed';
  } catch {
    return 'failed';
  }
}

async function publishStatus(env: StatusEnv, healthy: boolean): Promise<void> {
  const { STATUSPAGE_ORIGIN: origin, STATUSPAGE_PAGE_ID: pageId, STATUSPAGE_COMPONENT_ID: id } = env;
  if (!origin || !pageId || !id || !env.STATUSPAGE_API_TOKEN) throw new Error('Statuspage credentials are missing');

  const response = await fetch(new URL('/api/v2/summary.json', origin), {
    cache: 'no-store',
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`Statuspage summary returned HTTP ${response.status}`);
  const summary = (await response.json()) as StatuspageSummary;
  const component = summary.components.find((entry) => entry.id === id);
  if (!component) throw new Error('Statuspage component was not found');

  // Leave incident and maintenance updates to the operator while they are active.
  if (summary.incidents.some((incident) => !['resolved', 'postmortem'].includes(incident.status))) return;
  if (summary.scheduled_maintenances.some(({ status }) => ['in_progress', 'verifying'].includes(status))) return;

  const status = healthy ? 'operational' : 'partial_outage';
  const previous = healthy ? 'partial_outage' : 'operational';
  if (component.status !== previous) return;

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
}

export default {
  async scheduled(_controller: unknown, env: StatusEnv): Promise<void> {
    const token = env.EMBED_PROBE_TOKEN;
    if (!token) throw new Error('Embed probe credentials are missing');

    const first = await probeEmbed(env.PROBE_ORIGIN, token);
    const outcome = first === 'failed' ? await probeEmbed(env.PROBE_ORIGIN, token) : first;
    const publishing = env.STATUSPAGE_PUBLISH === 'true';
    const event = { event: 'EmbedHealthCheck', outcome, publishing };
    if (outcome === 'healthy') console.info(event);
    else console.error(event);

    if (publishing && outcome !== 'unconfigured') await publishStatus(env, outcome === 'healthy');
  },
};
