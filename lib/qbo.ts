import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto'
import { and, asc, eq } from 'drizzle-orm'
import { db, qboConnections } from '@/lib/db'

// QuickBooks Online, read-only. The Hub connects once through Intuit's OAuth flow
// (/api/qbo/connect) and stores the tokens encrypted; the budget agent then reads
// reports and transactions through /api/mcp. Every call to Intuit from here is a GET -
// Intuit has no read-only scope, so read-only is enforced in this file: there is no
// function that sends anything else.
//
// Env: QBO_CLIENT_ID, QBO_CLIENT_SECRET, QBO_TOKEN_KEY (any long random string),
// QBO_REDIRECT_URI (optional; defaults to <origin>/api/qbo/callback),
// QBO_ENVIRONMENT ('production' default, or 'sandbox').

const AUTH_URL = 'https://appcenter.intuit.com/connect/oauth2'
const TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer'
const SCOPE = 'com.intuit.quickbooks.accounting'
const MINOR_VERSION = '75'
/** Refresh this long before the access token (1 hour) runs out. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000

export class QboError extends Error {
  constructor(message: string, readonly status = 502) { super(message) }
}

const RECONNECT = 'The QuickBooks connection is no longer valid. Reconnect it from the Budget page in Kanaan Hub.'

class InvalidGrantError extends QboError {
  constructor() { super(RECONNECT, 409) }
}

const apiBase = () =>
  process.env.QBO_ENVIRONMENT === 'sandbox'
    ? 'https://sandbox-quickbooks.api.intuit.com'
    : 'https://quickbooks.api.intuit.com'

export function qboConfigured() {
  return !!(process.env.QBO_CLIENT_ID && process.env.QBO_CLIENT_SECRET && process.env.QBO_TOKEN_KEY)
}

function requireConfig() {
  if (!qboConfigured())
    throw new QboError('QuickBooks is not set up on this server (QBO_CLIENT_ID, QBO_CLIENT_SECRET, QBO_TOKEN_KEY)', 503)
}

// ── Token encryption (AES-256-GCM) ────────────────────────────────────────────
const key = () => createHash('sha256').update(process.env.QBO_TOKEN_KEY ?? '').digest()

export function encrypt(plain: string) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key(), iv)
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join(':')
}

export function decrypt(stored: string) {
  const [v, iv, tag, ct] = stored.split(':')
  if (v !== 'v1') throw new QboError('Unreadable stored QuickBooks token', 500)
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'))
  d.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8')
}

// ── OAuth state (CSRF protection) ─────────────────────────────────────────────
// The state is self-verifying instead of being matched against a cookie: a cookie set
// on the way out was lost on the way back in, behind Clerk's handshake redirect on a
// cross-site return from Intuit. It carries the signed-in user and the time, signed
// with QBO_TOKEN_KEY, and is accepted only for that same user within 10 minutes.
const STATE_TTL_MS = 10 * 60 * 1000

function stateSignature(payload: string) {
  return createHmac('sha256', key()).update(`qbo-state:${payload}`).digest('base64url')
}

export function createState(userId: string, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ u: userId, t: now, n: randomBytes(12).toString('base64url') })).toString('base64url')
  return `${payload}.${stateSignature(payload)}`
}

/** Why a returned state was rejected, or null when it is good. */
export function checkState(state: string | null, userId: string, now = Date.now()): string | null {
  if (!state) return 'missing state'
  const [payload, sig] = state.split('.')
  if (!payload || !sig) return 'malformed state'
  const expected = stateSignature(payload)
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return 'bad signature'
  let data: { u?: string; t?: number }
  try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) } catch { return 'unreadable state' }
  if (data.u !== userId) return 'different user'
  if (typeof data.t !== 'number' || now - data.t > STATE_TTL_MS || data.t - now > 60_000) return 'expired state'
  return null
}

// ── OAuth ─────────────────────────────────────────────────────────────────────
export function redirectUri(origin: string) {
  return process.env.QBO_REDIRECT_URI || `${origin}/api/qbo/callback`
}

export function authorizeUrl(state: string, origin: string) {
  requireConfig()
  const p = new URLSearchParams({
    client_id: process.env.QBO_CLIENT_ID!, response_type: 'code', scope: SCOPE,
    redirect_uri: redirectUri(origin), state,
  })
  return `${AUTH_URL}?${p}`
}

type TokenResponse = { access_token: string; refresh_token: string; expires_in: number; x_refresh_token_expires_in: number }

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const basic = Buffer.from(`${process.env.QBO_CLIENT_ID}:${process.env.QBO_CLIENT_SECRET}`).toString('base64')
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const tid = res.headers.get('intuit_tid')
    console.error('[qbo] token request failed', { grant: body.grant_type, status: res.status, error: data.error ?? null, intuit_tid: tid })
    // invalid_grant: the refresh token (or auth code) is no longer valid - revoked in
    // QuickBooks, expired, or already used. Nothing to retry; the user must reconnect.
    if (data.error === 'invalid_grant') throw new InvalidGrantError()
    throw new QboError(`Intuit token request failed: ${data.error ?? res.status}${data.error_description ? ` (${data.error_description})` : ''}${tid ? ` (intuit_tid ${tid})` : ''}`)
  }
  return data as TokenResponse
}

function tokenColumns(t: TokenResponse) {
  const now = Date.now()
  return {
    accessToken: encrypt(t.access_token),
    refreshToken: encrypt(t.refresh_token),
    accessExpiresAt: new Date(now + t.expires_in * 1000),
    refreshExpiresAt: new Date(now + t.x_refresh_token_expires_in * 1000),
    updatedAt: new Date(),
  }
}

/** Finishes the OAuth flow: swaps the code for tokens and stores the connection. */
export async function completeConnection(code: string, realmId: string, origin: string, connectedBy: string) {
  requireConfig()
  const t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(origin) })
  const cols = tokenColumns(t)
  const [row] = await db.insert(qboConnections)
    .values({ realmId, ...cols, connectedBy, connectedAt: new Date() })
    .onConflictDoUpdate({ target: qboConnections.realmId, set: { ...cols, connectedBy, connectedAt: new Date() } })
    .returning()
  // Name the company so the status line and the agent can confirm it's the right one.
  try {
    const info = await qboGet<{ CompanyInfo: { CompanyName: string; LegalName?: string } }>(`companyinfo/${realmId}`, {}, row)
    await db.update(qboConnections).set({ companyName: info.CompanyInfo.CompanyName }).where(eq(qboConnections.id, row.id))
  } catch (e) {
    console.error('[qbo] connected, but company info failed', e)
  }
  return row
}

type Connection = typeof qboConnections.$inferSelect

export async function getConnection(): Promise<Connection> {
  requireConfig()
  const [row] = await db.select().from(qboConnections).orderBy(asc(qboConnections.id)).limit(1)
  if (!row) throw new QboError('QuickBooks is not connected. Connect it from the Budget page in Kanaan Hub.', 409)
  return row
}

/**
 * A valid access token, refreshing it when it is about to expire. Intuit rotates the
 * refresh token, so the new one is stored - only if the row still holds the token this
 * refresh used; when two requests refresh at once, the loser reads the winner's tokens.
 */
async function accessToken(conn: Connection, force = false): Promise<string> {
  if (!force && conn.accessExpiresAt.getTime() - Date.now() > REFRESH_MARGIN_MS) return decrypt(conn.accessToken)
  if (conn.refreshExpiresAt.getTime() <= Date.now())
    throw new QboError(RECONNECT, 409)
  let t: TokenResponse
  try {
    t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: decrypt(conn.refreshToken) })
  } catch (e) {
    if (e instanceof InvalidGrantError) {
      // Another request may have just rotated the token; if the row moved on, use that.
      const [fresh] = await db.select().from(qboConnections).where(eq(qboConnections.id, conn.id))
      if (fresh && fresh.refreshToken !== conn.refreshToken && fresh.accessExpiresAt.getTime() > Date.now()) return decrypt(fresh.accessToken)
      // Otherwise the grant is dead: mark it expired so the Budget page offers Reconnect.
      await db.update(qboConnections).set({ refreshExpiresAt: new Date(), accessExpiresAt: new Date(), updatedAt: new Date() })
        .where(and(eq(qboConnections.id, conn.id), eq(qboConnections.refreshToken, conn.refreshToken)))
    }
    throw e
  }
  const cols = tokenColumns(t)
  const updated = await db.update(qboConnections).set(cols)
    .where(and(eq(qboConnections.id, conn.id), eq(qboConnections.refreshToken, conn.refreshToken)))
    .returning({ id: qboConnections.id })
  if (!updated.length) {
    const [fresh] = await db.select().from(qboConnections).where(eq(qboConnections.id, conn.id))
    return decrypt(fresh.accessToken)
  }
  Object.assign(conn, cols)
  return t.access_token
}

/** GET from the QBO Accounting API for the connected company. The only way this module talks to QBO data. */
export async function qboGet<T = unknown>(path: string, params: Record<string, string>, conn?: Connection): Promise<T> {
  const c = conn ?? await getConnection()
  const url = `${apiBase()}/v3/company/${c.realmId}/${path}?${new URLSearchParams({ ...params, minorversion: MINOR_VERSION })}`
  for (const force of [false, true]) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${await accessToken(c, force)}`, Accept: 'application/json' }, cache: 'no-store' })
    if (res.status === 401 && !force) continue // token revoked early: refresh once and retry
    const data = await res.json().catch(() => null)
    if (!res.ok) {
      const fault = data?.Fault?.Error?.[0]
      const tid = res.headers.get('intuit_tid')
      const message = `QuickBooks ${res.status}: ${fault ? `${fault.Message}${fault.Detail ? ` - ${fault.Detail}` : ''}` : res.statusText}${tid ? ` (intuit_tid ${tid})` : ''}`
      // Logged with Intuit's transaction id so their support can trace the request.
      console.error('[qbo] API error', { path, status: res.status, intuit_tid: tid, fault: data?.Fault ?? null })
      throw new QboError(message, res.status === 400 ? 400 : 502)
    }
    return data as T
  }
  throw new QboError('QuickBooks rejected the refreshed token. Reconnect it from the Budget page.', 409)
}

export async function connectionStatus() {
  if (!qboConfigured()) return { configured: false, connected: false as const }
  const [row] = await db.select().from(qboConnections).orderBy(asc(qboConnections.id)).limit(1)
  if (!row) return { configured: true, connected: false as const }
  return {
    configured: true, connected: true as const, realmId: row.realmId, companyName: row.companyName,
    connectedBy: row.connectedBy, connectedAt: row.connectedAt,
    reconnectBy: row.refreshExpiresAt, expired: row.refreshExpiresAt.getTime() <= Date.now(),
  }
}

// ── Reports ───────────────────────────────────────────────────────────────────
type ColData = { value?: string; id?: string }
type ReportRow = {
  type?: 'Section' | 'Data'; group?: string
  Header?: { ColData: ColData[] }; Rows?: { Row?: ReportRow[] }; Summary?: { ColData: ColData[] }; ColData?: ColData[]
}
export type QboReport = {
  Header: Record<string, unknown>
  Columns: { Column: { ColTitle: string; ColType: string; MetaData?: { Name: string; Value: string }[] }[] }
  Rows: { Row?: ReportRow[] }
}

export type FlatRow = {
  kind: 'Header' | 'Data' | 'Summary'
  label: string
  id?: string
  path: string[]
  group?: string
  values: Record<string, number | string | null>
}

/**
 * Turns Intuit's nested report JSON into one row per line: sections become a Header row
 * and a Summary row (their totals), and every Data row carries its section path. The
 * first column is the label (with the account or transaction id when Intuit gives one);
 * numeric columns become numbers, empty cells null.
 */
export function flattenReport(report: QboReport) {
  const cols = report.Columns?.Column ?? []
  // The first column is each row's label (account name on P&L/Balance Sheet, the date on
  // the General Ledger); it keeps its own title when it has one.
  const titles = cols.map((c, i) => c.ColTitle || (i === 0 ? 'label' : c.MetaData?.find(m => m.Name === 'ColKey')?.Value || `col${i}`))
  const money = cols.map(c => c.ColType === 'Money')
  const rows: FlatRow[] = []

  const cells = (cd: ColData[] = []) => {
    const values: FlatRow['values'] = {}
    cd.slice(1).forEach((c, i) => {
      const t = titles[i + 1]; const raw = c.value ?? ''
      values[t] = raw === '' ? null : money[i + 1] && !Number.isNaN(Number(raw)) ? Number(raw) : raw
      if (c.id && !money[i + 1]) values[`${t} id`] = c.id
    })
    return values
  }

  const walk = (list: ReportRow[] = [], path: string[]) => {
    for (const r of list) {
      if (r.type === 'Section' || r.Header || r.Rows) {
        const label = r.Header?.ColData?.[0]?.value ?? r.group ?? ''
        if (r.Header) rows.push({ kind: 'Header', label, id: r.Header.ColData[0]?.id, path, group: r.group, values: cells(r.Header.ColData) })
        walk(r.Rows?.Row, label ? [...path, label] : path)
        if (r.Summary) rows.push({ kind: 'Summary', label: r.Summary.ColData[0]?.value ?? `Total ${label}`, path, group: r.group, values: cells(r.Summary.ColData) })
      } else if (r.ColData) {
        rows.push({ kind: 'Data', label: r.ColData[0]?.value ?? '', id: r.ColData[0]?.id, path, group: r.group, values: cells(r.ColData) })
      }
    }
  }
  walk(report.Rows?.Row, [])
  return { header: report.Header, columns: titles, rows }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
function dates(start: unknown, end: unknown) {
  if (typeof start !== 'string' || !DATE_RE.test(start) || typeof end !== 'string' || !DATE_RE.test(end))
    throw new QboError('start_date and end_date must be YYYY-MM-DD', 400)
  if (start > end) throw new QboError('start_date is after end_date', 400)
  return { start_date: start, end_date: end }
}
const method = (m: unknown) => (m === 'Accrual' ? 'Accrual' : 'Cash')

export async function profitAndLoss(a: { start_date: string; end_date: string; accounting_method?: string; by_month?: boolean }) {
  const r = await qboGet<QboReport>('reports/ProfitAndLoss', {
    ...dates(a.start_date, a.end_date), accounting_method: method(a.accounting_method),
    ...(a.by_month === false ? {} : { summarize_column_by: 'Month' }),
  })
  return flattenReport(r)
}

export async function balanceSheet(a: { start_date: string; end_date: string; accounting_method?: string; by_month?: boolean }) {
  const r = await qboGet<QboReport>('reports/BalanceSheet', {
    ...dates(a.start_date, a.end_date), accounting_method: method(a.accounting_method),
    ...(a.by_month === false ? {} : { summarize_column_by: 'Month' }),
  })
  return flattenReport(r)
}

/** Every posting to one account in the period, with the transaction behind it. */
export async function accountLines(a: { account_id: string; start_date: string; end_date: string; accounting_method?: string }) {
  if (!/^\d+$/.test(String(a.account_id ?? ''))) throw new QboError('account_id must be a QuickBooks account id (digits)', 400)
  const r = await qboGet<QboReport>('reports/GeneralLedger', {
    ...dates(a.start_date, a.end_date), accounting_method: method(a.accounting_method), account: String(a.account_id),
    columns: 'tx_date,txn_type,doc_num,name,memo,split_acc,subt_nat_amount',
  })
  return flattenReport(r)
}

/**
 * QBO's query language, SELECT only (it has no other verbs, but the check keeps this
 * tool's purpose plain). Useful for the lines of a journal entry or purchase.
 */
export async function query(q: string) {
  const text = String(q ?? '').trim()
  if (!/^select\s/i.test(text)) throw new QboError('Only SELECT queries are allowed', 400)
  const capped = /\bmaxresults\b/i.test(text) ? text : `${text} MAXRESULTS 200`
  const r = await qboGet<{ QueryResponse: Record<string, unknown> }>('query', { query: capped })
  return r.QueryResponse
}
