// Creates or updates the Kanaan monthly budget agent on Anthropic's Managed Agents, from
// agents/budget-agent/{config.json, system-prompt.md}. Resource IDs are kept in
// agents/budget-agent/ids.json (commit it), so re-running updates instead of duplicating.
//
//   npx tsx scripts/setup-budget-agent.ts                          plan only, changes nothing
//   npx tsx scripts/setup-budget-agent.ts --apply                  environment, agent, vault
//   npx tsx scripts/setup-budget-agent.ts --apply --deployment     ...and the monthly schedule
//   npx tsx scripts/setup-budget-agent.ts --test-run --month=2026-10 [--out=<file>]
//        a test session that reads everything but writes nothing to the Hub (see TEST_MESSAGE)
//
// Uses BUDGET_AGENT_ANTHROPIC_KEY (an Anthropic Console API key for the org that runs the
// agent) and MCP_API_TOKEN from .env.local. Neither is printed. It is a separate entry from
// ANTHROPIC_API_KEY because `vercel env pull` rewrites that one (as an empty placeholder).
// Raw HTTP rather than the SDK: the installed SDK predates deployments and session budgets.

import { config } from 'dotenv'
config({ path: '.env.local', quiet: true, override: true }) // the file wins over the shell
import { existsSync, readFileSync, writeFileSync } from 'fs'
import path from 'path'

const DIR = path.join(process.cwd(), 'agents', 'budget-agent')
const IDS_FILE = path.join(DIR, 'ids.json')
const cfg = JSON.parse(readFileSync(path.join(DIR, 'config.json'), 'utf8'))
const system = readFileSync(path.join(DIR, 'system-prompt.md'), 'utf8')
type Ids = { environmentId?: string; agentId?: string; agentVersion?: number; vaultId?: string; credentialId?: string; deploymentId?: string }
const ids: Ids = existsSync(IDS_FILE) ? JSON.parse(readFileSync(IDS_FILE, 'utf8')) : {}
const saveIds = () => writeFileSync(IDS_FILE, JSON.stringify(ids, null, 2) + '\n')

const args = process.argv.slice(2)
const flag = (f: string) => args.includes(f)
const opt = (name: string) => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3)

async function api<T = any>(method: 'GET' | 'POST', p: string, body?: unknown): Promise<T> {
  const key = process.env.BUDGET_AGENT_ANTHROPIC_KEY
  if (!key) throw new Error('BUDGET_AGENT_ANTHROPIC_KEY is not set in .env.local')
  const res = await fetch(`https://api.anthropic.com${p}`, {
    method,
    headers: {
      'x-api-key': key, 'anthropic-version': '2026-10-21',
      'anthropic-beta': 'managed-agents-2026-04-01', 'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  const data = text ? JSON.parse(text) : {}
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status}: ${JSON.stringify(data.error ?? data)}`)
  return data as T
}

const agentBody = () => ({ ...cfg.agent, system, metadata: { project: 'kanaan-hub', managed_by: 'scripts/setup-budget-agent.ts' } })

async function plan() {
  console.log('Plan (nothing changed):')
  console.log(`  environment  ${ids.environmentId ? `update ${ids.environmentId}` : 'create'}  ${cfg.environment.name}`)
  console.log(`  agent        ${ids.agentId ? `update ${ids.agentId} (v${ids.agentVersion})` : 'create'}  ${cfg.agent.name} · ${cfg.agent.model.id} · MCP ${cfg.agent.mcp_servers[0].url}`)
  console.log(`  vault        ${ids.vaultId ? `keep ${ids.vaultId}` : 'create'}  ${cfg.vault.display_name}`)
  console.log(`  credential   ${ids.credentialId ? `keep ${ids.credentialId}` : 'create'}  static bearer for ${cfg.credential.mcp_server_url} (value from ${cfg.credential.token_env})`)
  console.log(`  deployment   ${ids.deploymentId ? `update ${ids.deploymentId}` : 'create (with --deployment)'}  "${cfg.deployment.schedule.expression}" ${cfg.deployment.schedule.timezone}, budget $${Number(cfg.deployment.budget.max_list_cost.amount) / 100} per run`)
  console.log(`  system prompt ${system.length} characters`)
}

async function apply() {
  if (ids.environmentId) await api('POST', `/v1/environments/${ids.environmentId}`, cfg.environment)
  else { ids.environmentId = (await api('POST', '/v1/environments', cfg.environment)).id; saveIds() }
  console.log('environment', ids.environmentId)

  if (ids.agentId) {
    const a = await api('POST', `/v1/agents/${ids.agentId}`, { ...agentBody(), version: ids.agentVersion })
    ids.agentVersion = a.version
  } else {
    const a = await api('POST', '/v1/agents', agentBody())
    ids.agentId = a.id; ids.agentVersion = a.version
  }
  saveIds(); console.log('agent', ids.agentId, `v${ids.agentVersion}`)

  if (!ids.vaultId) { ids.vaultId = (await api('POST', '/v1/vaults', cfg.vault)).id; saveIds() }
  console.log('vault', ids.vaultId)
  if (!ids.credentialId) {
    const token = process.env[cfg.credential.token_env]
    if (!token) throw new Error(`${cfg.credential.token_env} is not set in .env.local`)
    const c = await api('POST', `/v1/vaults/${ids.vaultId}/credentials`, {
      display_name: cfg.credential.display_name,
      auth: { type: 'static_bearer', mcp_server_url: cfg.credential.mcp_server_url, token },
    })
    ids.credentialId = c.id; saveIds()
  }
  console.log('credential', ids.credentialId)

  if (flag('--deployment')) {
    const body = {
      name: cfg.deployment.name, agent: ids.agentId, environment_id: ids.environmentId, vault_ids: [ids.vaultId],
      initial_events: [{ type: 'user.message', content: [{ type: 'text', text: cfg.deployment.message }] }],
      schedule: cfg.deployment.schedule, budget: cfg.deployment.budget,
    }
    const d = ids.deploymentId
      ? await api('POST', `/v1/deployments/${ids.deploymentId}`, body)
      : await api('POST', '/v1/deployments', body)
    ids.deploymentId = d.id; saveIds()
    console.log('deployment', d.id, d.status, 'next runs:', (d.schedule?.upcoming_runs_at ?? []).slice(0, 3).join(', '))
  }
}

const TEST_MESSAGE = (month: string) =>
  `TEST RUN - do not change anything. Process ${month} only, following your instructions, with one exception: ` +
  `do NOT call write_actuals or save_report. Instead, end with (1) a JSON block of exactly what you would send to ` +
  `write_actuals (month, values, capex, bank_end, status, note) and (2) the report you would save.`

async function testRun(month: string) {
  if (!ids.agentId || !ids.environmentId || !ids.vaultId) throw new Error('Run --apply first')
  // A session-local copy of the agent without the two write tools, so the test cannot write
  // even if it ignored the instruction.
  const agent = await api('GET', `/v1/agents/${ids.agentId}`)
  const tools = agent.tools.map((t: any) => t.type !== 'mcp_toolset' ? t : {
    ...t, configs: [{ name: 'write_actuals', enabled: false }, { name: 'save_report', enabled: false }],
  })
  const s = await api('POST', '/v1/sessions', {
    agent: ids.agentId, environment_id: ids.environmentId, vault_ids: [ids.vaultId],
    title: `Test run ${month}`, budget: { type: 'limit', max_list_cost: { amount: '1500', currency: 'USD' } },
  })
  await api('POST', `/v1/sessions/${s.id}`, { agent: { tools } })
  await api('POST', `/v1/sessions/${s.id}/events`, { events: [{ type: 'user.message', content: [{ type: 'text', text: TEST_MESSAGE(month) }] }] })
  console.log('session', s.id, 'started; waiting...')

  const started = Date.now()
  let status = 'running', stop: unknown = null
  while (Date.now() - started < 45 * 60e3) {
    await new Promise(r => setTimeout(r, 15000))
    const cur = await api('GET', `/v1/sessions/${s.id}`)
    status = cur.status; stop = cur.stop_reason
    if (status === 'terminated' || (status === 'idle' && Date.now() - started > 30e3)) break
  }
  const events: any[] = []
  let page: string | null = null
  do {
    const r: any = await api('GET', `/v1/sessions/${s.id}/events?limit=100${page ? `&page=${encodeURIComponent(page)}` : ''}`)
    events.push(...r.data); page = r.next_page ?? null
  } while (page)

  const toolCalls = events.filter(e => e.type === 'agent.mcp_tool_use').map(e => e.name)
  const errors = events.filter(e => e.type === 'session.error' || (e.type === 'agent.mcp_tool_result' && e.is_error))
  const text = events.filter(e => e.type === 'agent.message').flatMap(e => e.content.filter((c: any) => c.type === 'text').map((c: any) => c.text)).join('\n\n')
  const usage = (await api('GET', `/v1/sessions/${s.id}`)).usage
  const out = [
    `# Test run ${month} - session ${s.id}`,
    `status ${status}; stop ${JSON.stringify(stop)}; list cost ${JSON.stringify(usage?.list_cost ?? null)}`,
    `MCP tool calls (${toolCalls.length}): ${toolCalls.join(', ')}`,
    `errors: ${errors.length ? JSON.stringify(errors.map(e => e.error ?? e.content), null, 1) : 'none'}`,
    '', text,
  ].join('\n')
  const file = opt('out')
  if (file) { writeFileSync(file, out); console.log('written to', file) } else console.log(out)
}

;(async () => {
  if (flag('--test-run')) {
    const month = opt('month')
    if (!month || !/^\d{4}-\d{2}$/.test(month)) throw new Error('--test-run needs --month=YYYY-MM')
    await testRun(month)
  } else if (flag('--apply')) await apply()
  else await plan()
})().catch(e => { console.error('ERR', e.message); process.exit(1) })
