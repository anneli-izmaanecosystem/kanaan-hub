import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Terms of use · Kanaan Hub' }

export default function TermsPage() {
  return (
    <>
      <h1>Terms of use (end-user licence)</h1>
      <p className="text-xs text-gray-500">Last updated 30 November 2026</p>

      <p>
        Kanaan Hub is software built and operated by Simba Ventures (Pty) Ltd, trading as Kanaan Guest Farm
        (&ldquo;we&rdquo;), for running our own guest farm. These terms apply to everyone who signs in to it.
      </p>

      <h2>Who may use it</h2>
      <ul>
        <li>Only people we authorise (our owners, staff and advisers) may sign in, using their own account.</li>
        <li>Kanaan Hub is for our internal business use only. It is not licensed, sold or made available to anyone else.</li>
      </ul>

      <h2>QuickBooks Online connection</h2>
      <ul>
        <li>Kanaan Hub connects only to our own QuickBooks Online company, with the approval of an authorised user of that company.</li>
        <li>Access is read-only. Kanaan Hub reads reports and transactions to prepare our budget and does not change anything in QuickBooks.</li>
        <li>The connection can be removed at any time from QuickBooks Online.</li>
      </ul>

      <h2>Use of information</h2>
      <p>
        Information in Kanaan Hub, including figures read from QuickBooks, is confidential to Kanaan Guest Farm and may
        be used only for running the business. Our <a href="/legal/privacy" className="underline">privacy policy</a> explains how it is handled.
      </p>

      <h2>No warranty</h2>
      <p>
        Kanaan Hub is provided as is, for internal use. Budget figures and reports are management information and should
        be checked against the books before they are relied on for tax, statutory or lending purposes.
      </p>

      <h2>Contact</h2>
      <p>
        <a href="mailto:bookings@kanaanguestfarm.com" className="underline">bookings@kanaanguestfarm.com</a>
      </p>
    </>
  )
}
