import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { forwardToBot } from '@/lib/bot'

// A free-text reply from the WhatsApp tab. The WhatsApp service sends it and records it in
// the thread; it refuses outside the 24-hour window, when only a template may go.
export async function POST(req: NextRequest, { params }: { params: Promise<{ phone: string }> }) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const body = await req.json().catch(() => null) as { text?: unknown } | null
  const text = typeof body?.text === 'string' ? body.text.trim() : ''
  if (!text) return NextResponse.json({ error: 'Type a message first' }, { status: 400 })

  const phone = decodeURIComponent((await params).phone).trim()
  return forwardToBot('POST', `/dashboard/conversations/${encodeURIComponent(phone)}/reply`, { text })
}
