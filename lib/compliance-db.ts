import { eq } from 'drizzle-orm'
import { db, complianceItems } from '@/lib/db'
import { nextOccurrence, type ComplianceInput, type ComplianceItem } from '@/lib/compliance'
import { todaySA } from '@/lib/date-sa'

// Reads and writes compliance_items. The rules are in lib/compliance.ts.

type Row = typeof complianceItems.$inferSelect

export const toItem = (r: Row): ComplianceItem => ({
  id: r.id,
  entity: r.entity,
  obligation: r.obligation,
  period: r.period,
  dueDate: r.dueDate,
  status: r.status,
  handledBy: r.handledBy,
  notes: r.notes,
  recurrence: r.recurrence,
  nextDateKnown: r.nextDateKnown,
  dueDay: r.dueDay,
  nextItemId: r.nextItemId,
  completedOn: r.completedOn,
})

export async function listItems(): Promise<ComplianceItem[]> {
  const rows = await db.select().from(complianceItems)
  return rows.map(toItem)
}

export async function insertItems(items: ComplianceInput[]): Promise<ComplianceItem[]> {
  if (!items.length) return []
  const rows = await db.insert(complianceItems).values(items).returning()
  return rows.map(toItem)
}

/**
 * Applies an edit. Ticking an item off (open → submitted or paid) records the day and, for
 * a repeating item, adds the next one; that happens once per item, so moving it on from
 * submitted to paid, or back to open and off again, doesn't add a second repeat.
 */
export async function updateItem(id: number, changes: Partial<ComplianceInput>) {
  const [before] = await db.select().from(complianceItems).where(eq(complianceItems.id, id))
  if (!before) return null
  const after = { ...toItem(before), ...changes }

  const patch: Partial<Row> = { ...changes, updatedAt: new Date() }
  if (before.status === 'open' && after.status !== 'open') patch.completedOn = todaySA()
  if (after.status === 'open') patch.completedOn = null

  let created: ComplianceItem | null = null
  if (after.status !== 'open' && before.nextItemId == null) {
    const next = nextOccurrence(after)
    if (next) {
      ;[created] = await insertItems([next])
      patch.nextItemId = created.id
    }
  }
  const [row] = await db.update(complianceItems).set(patch).where(eq(complianceItems.id, id)).returning()
  return { item: toItem(row), created }
}

export async function deleteItem(id: number) {
  const rows = await db.delete(complianceItems).where(eq(complianceItems.id, id)).returning({ id: complianceItems.id })
  return rows.length > 0
}
