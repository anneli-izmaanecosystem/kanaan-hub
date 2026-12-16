import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { cleanItem } from '@/lib/compliance'
import { deleteItem, updateItem } from '@/lib/compliance-db'

// One compliance item: edit it (ticking it off is an edit of its status) or remove it.

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })

  const id = Number((await params).id)
  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Send the fields to change.' }, { status: 400 })
  const { item, errors } = cleanItem(body, true)
  if (errors.length) return NextResponse.json({ error: errors.join(' ') }, { status: 400 })

  const result = await updateItem(id, item)
  if (!result) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json(result)
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const ok = await deleteItem(Number((await params).id))
  if (!ok) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ ok: true })
}
