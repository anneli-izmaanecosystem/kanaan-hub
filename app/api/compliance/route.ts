import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { cleanItem, itemsFromCsv, type ComplianceInput } from '@/lib/compliance'
import { insertItems, listItems } from '@/lib/compliance-db'

// The compliance calendar: every item, and adding one (the form) or many (a CSV import).

export async function GET() {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  return NextResponse.json(await listItems())
}

/** Body: one item, or { csv: '...' } to import several. Nothing is saved if any row is wrong. */
export async function POST(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Send an item or { csv }.' }, { status: 400 })

  if (typeof body.csv === 'string') {
    const { items, errors } = itemsFromCsv(body.csv)
    if (errors.length) return NextResponse.json({ error: `Nothing imported. ${errors.join(' ')}` }, { status: 400 })
    return NextResponse.json({ created: await insertItems(items) })
  }

  const { item, errors } = cleanItem(body)
  if (errors.length) return NextResponse.json({ error: errors.join(' ') }, { status: 400 })
  return NextResponse.json({ created: await insertItems([item as ComplianceInput]) })
}
