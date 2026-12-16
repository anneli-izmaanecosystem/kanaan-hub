// PDF twin of the Word timesheet in lib/timesheet.ts, same layout numbers.
import React from 'react'
import { Document, Font, Page, Text, View, StyleSheet, renderToBuffer } from '@react-pdf/renderer'
import {
  COLUMNS, COLUMN_WIDTHS, FIELD_ROW_H, FIELD_WIDTHS, FOOTER, GREEN, HEADER_ROW_H, PAGE, WEEKEND,
  fieldRows, rowHeight, type Sheet,
} from '@/lib/timesheet'
import { SYMBOLS_FONT } from '@/lib/timesheet-symbols-font'

Font.register({ family: 'Symbols', src: SYMBOLS_FONT })
// Helvetica has no "≤"/"≥", so those two characters are set in the Symbols font.
const footerParts = FOOTER.split(/([≤≥])/)

const pt = (twips: number) => twips / 20
const border = '#808080'

const s = StyleSheet.create({
  page:   { fontFamily: 'Helvetica', fontSize: 7.5, color: '#000', paddingVertical: PAGE.marginY, paddingHorizontal: PAGE.marginX },
  title:  { fontFamily: 'Helvetica-Bold', fontSize: 14, color: `#${GREEN}`, textAlign: 'center', marginBottom: 4 },
  fRow:   { flexDirection: 'row', height: FIELD_ROW_H, alignItems: 'flex-end' },
  fLabel: { fontFamily: 'Helvetica-Bold', fontSize: 8, paddingRight: 3, paddingBottom: 1 },
  fValue: { fontSize: 8, borderBottomWidth: 0.75, borderBottomColor: '#000', paddingLeft: 2, paddingBottom: 1, marginRight: 10, height: FIELD_ROW_H - 2, justifyContent: 'flex-end' },
  table:  { marginTop: 6, borderTopWidth: 0.5, borderLeftWidth: 0.5, borderColor: border },
  row:    { flexDirection: 'row' },
  cell:   { borderRightWidth: 0.5, borderBottomWidth: 0.5, borderColor: border, paddingHorizontal: 2.5, justifyContent: 'center' },
  head:   { backgroundColor: `#${GREEN}`, color: '#fff', fontFamily: 'Helvetica-Bold', textAlign: 'center' },
  footer: { marginTop: 3, fontSize: 6.5, color: '#404040', lineHeight: 1.2 },
})

function TimesheetPdf({ sheet }: { sheet: Sheet }) {
  const h = rowHeight(sheet.days.length)
  return (
    <Document title={sheet.title} creator="Kanaan Hub">
      <Page size="A4" orientation="landscape" style={s.page}>
        <Text style={s.title}>{sheet.title}</Text>
        {fieldRows(sheet).map((row, r) => (
          <View key={r} style={s.fRow}>
            {row.map(([label, value], i) => (
              <React.Fragment key={label}>
                <Text style={[s.fLabel, { width: pt(FIELD_WIDTHS[i * 2]) }]}>{label}</Text>
                <View style={[s.fValue, { width: pt(FIELD_WIDTHS[i * 2 + 1]) - 10 }]}><Text>{value}</Text></View>
              </React.Fragment>
            ))}
          </View>
        ))}
        <View style={s.table}>
          <View style={[s.row, { height: HEADER_ROW_H }]}>
            {COLUMNS.map((c, i) => (
              <View key={c} style={[s.cell, s.head, { width: pt(COLUMN_WIDTHS[i]) }]}><Text>{c}</Text></View>
            ))}
          </View>
          {sheet.days.map(d => (
            <View key={d.iso} style={[s.row, { height: h }]} wrap={false}>
              {COLUMNS.map((c, i) => (
                <View key={c} style={[s.cell, { width: pt(COLUMN_WIDTHS[i]) }, d.weekend ? { backgroundColor: `#${WEEKEND}` } : {}]}>
                  {i === 0 && <Text style={{ fontFamily: 'Helvetica-Bold' }}>{d.label}</Text>}
                </View>
              ))}
            </View>
          ))}
        </View>
        <Text style={s.footer}>
          {footerParts.map((part, i) => (i % 2 ? <Text key={i} style={{ fontFamily: 'Symbols' }}>{part}</Text> : part))}
        </Text>
      </Page>
    </Document>
  )
}

export function timesheetPdf(sheet: Sheet): Promise<Buffer> {
  return renderToBuffer(<TimesheetPdf sheet={sheet} />)
}
