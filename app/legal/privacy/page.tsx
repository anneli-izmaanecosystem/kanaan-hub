import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Privacy policy · Kanaan Hub' }

export default function PrivacyPage() {
  return (
    <>
      <h1>Privacy policy</h1>
      <p className="text-xs text-gray-500">Last updated 30 November 2026</p>

      <p>
        Kanaan Hub is the internal management system of Simba Ventures (Pty) Ltd, trading as Kanaan Guest Farm,
        R40, Hazyview, Mpumalanga, South Africa (&ldquo;we&rdquo;). It is used only by our own staff to run the guest farm:
        bookings, payroll, fuel, and our budget. It is not offered to the public or to other businesses.
      </p>

      <h2>QuickBooks Online data</h2>
      <p>
        When we connect our own QuickBooks Online company to Kanaan Hub, Kanaan Hub reads accounting data from it
        (reports such as profit and loss and balance sheet, account transactions and records) to compare our actual
        results with our budget. The connection is read-only: Kanaan Hub does not create, change or delete anything in
        QuickBooks.
      </p>
      <ul>
        <li>The access tokens Intuit issues are stored encrypted in our database and used only for this purpose.</li>
        <li>Figures taken from QuickBooks are kept in our budget records in Kanaan Hub.</li>
        <li>Our monthly budget report may be prepared with the help of an AI assistant (Anthropic&rsquo;s Claude), which processes the figures on our behalf to produce the report.</li>
        <li>We do not sell, rent or share this data with anyone else, and do not use it for advertising.</li>
      </ul>

      <h2>Other personal information</h2>
      <p>
        Kanaan Hub also holds the personal information we need to run the business, such as guest booking details and
        staff payroll records. It is processed in line with South Africa&rsquo;s Protection of Personal Information Act
        (POPIA), only for the purpose it was collected for, and is available only to authorised staff who sign in.
      </p>

      <h2>Where data is kept</h2>
      <p>
        Kanaan Hub runs on cloud services (Vercel for the application, Neon for the database, Clerk for sign-in), which
        may store data outside South Africa. Access is protected by sign-in and encrypted connections.
      </p>

      <h2>Disconnecting QuickBooks and deleting data</h2>
      <p>
        The QuickBooks connection can be removed at any time from the Apps section of QuickBooks Online, after which
        Kanaan Hub can no longer read any data. To ask about, correct or delete information we hold, contact us below.
      </p>

      <h2>Contact</h2>
      <p>
        Kanaan Guest Farm, R40, Hazyview, Mpumalanga, 1242, South Africa ·{' '}
        <a href="mailto:bookings@kanaanguestfarm.com" className="underline">bookings@kanaanguestfarm.com</a>
      </p>
    </>
  )
}
