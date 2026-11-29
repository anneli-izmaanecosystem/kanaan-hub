import { NextRequest, NextResponse } from 'next/server'
import { checkMcpAuth, handleRpc } from '@/lib/mcp'

// MCP endpoint for the monthly budget agent (Managed Agents). Public to Clerk (see
// proxy.ts) because the agent has no browser session; it authenticates with a bearer
// token instead. Stateless Streamable HTTP: POST only, JSON responses, no SSE.

export async function POST(req: NextRequest) {
  if (!checkMcpAuth(req.headers.get('authorization'))) {
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unauthorised' } },
      { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } },
    )
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 })
  }

  const batch = Array.isArray(body)
  const messages = (batch ? body : [body]) as Parameters<typeof handleRpc>[0][]
  const replies = (await Promise.all(messages.map(m => handleRpc(m)))).filter(r => r !== null)

  // Notifications and responses only: nothing to say back.
  if (replies.length === 0) return new NextResponse(null, { status: 202 })
  return NextResponse.json(batch ? replies : replies[0])
}

// No server-initiated stream on a stateless server.
export async function GET() {
  return new NextResponse(null, { status: 405, headers: { Allow: 'POST' } })
}
