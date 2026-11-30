import Link from 'next/link'

// Public legal pages (no sign-in): Intuit's production checklist for the QuickBooks
// connection asks for a privacy policy and an end-user licence URL.
export default function LegalLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-full bg-gray-50">
      <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
        <p className="text-sm font-semibold text-gray-900">Kanaan Hub</p>
        <p className="text-xs text-gray-500">Simba Ventures (Pty) Ltd, trading as Kanaan Guest Farm</p>
        <article className="mt-8 space-y-4 rounded-xl border border-gray-200 bg-white p-6 text-sm leading-relaxed text-gray-700 shadow-sm sm:p-8 [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:text-gray-900 [&_h2]:pt-2 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:text-gray-900 [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-5">
          {children}
        </article>
        <p className="mt-6 text-xs text-gray-500">
          <Link href="/legal/privacy" className="hover:underline">Privacy policy</Link>
          {' · '}
          <Link href="/legal/terms" className="hover:underline">Terms of use</Link>
        </p>
      </div>
    </div>
  )
}
