import type { Metadata } from "next";
import { absoluteUrl } from "@/lib/site";
import {
  DEMO_PATH,
  DEVELOPMENT_STATUS_NOTE,
  DOWNLOADS,
  GUIDES,
  RESOURCES_DESCRIPTION,
  RESOURCES_LIMITS,
  RESOURCES_PATH,
  RESOURCES_TITLE,
  TOOLS,
  type FreeResource,
} from "@/services/public-site/evidence-content";

export const metadata: Metadata = {
  title: RESOURCES_TITLE,
  description: RESOURCES_DESCRIPTION,
  alternates: { canonical: absoluteUrl(RESOURCES_PATH) },
  openGraph: { title: RESOURCES_TITLE, description: RESOURCES_DESCRIPTION, url: absoluteUrl(RESOURCES_PATH), type: "website", siteName: "FirstTry Evidence" },
};

const h2 = "font-display text-2xl font-bold tracking-tight mt-12";

function List({ items }: { items: ReadonlyArray<FreeResource> }) {
  return (
    <ul className="mt-4 space-y-4">
      {items.map((r) => (
        <li key={r.slug}>
          <a href={r.href} className="text-base font-medium text-primary underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2">{r.title}</a>
          <p className="mt-1 text-sm text-[var(--muted-foreground-accessible)]">{r.summary}</p>
        </li>
      ))}
    </ul>
  );
}

/** Static page in the FirstTry Evidence product area (uses the product layout). No client component, no analytics beyond the layout's consent-gated tracking. */
export default function FirstTryResourcesPage() {
  return (
    <main id="main" className="mx-auto w-full max-w-4xl flex-1 break-words px-6 py-12">
      <h1 className="font-display text-3xl font-bold tracking-tight">Free Jira access review tools and guides</h1>
      <p className="mt-4 text-base">
        Practical, free help for Jira Cloud administrators. Every guide is a complete manual method that works without the FirstTry Evidence app; the app is an optional way to automate parts of it.
      </p>
      <p role="note" className="mt-4 rounded border border-border p-3 text-sm">{DEVELOPMENT_STATUS_NOTE}</p>
      <h2 className={h2}>Guides</h2>
      <List items={GUIDES} />
      <h2 className={h2}>Tools</h2>
      <List items={TOOLS} />
      <h2 className={h2}>Downloads</h2>
      <List items={DOWNLOADS} />
      <h2 className={h2}>Try the workflow with fictional data</h2>
      <p className="mt-2 text-sm">
        <a href={DEMO_PATH} className="font-medium text-primary underline underline-offset-2 hover:no-underline">Open the synthetic demo</a>: the real interface running on recorded fictional results. No Jira data is used.
      </p>
      <h2 className={h2}>Limits to know</h2>
      <p className="mt-2 text-sm">{RESOURCES_LIMITS}</p>
      <p className="mt-6 text-sm text-[var(--muted-foreground-accessible)]">
        FirstTry Evidence is made by the same publisher as these resources. The tools and templates are free and independent of the app.
        {" "}
        <a href="https://marketplace.atlassian.com/apps/3096130889/firsttry-audit-evidence-for-jira?utm_source=opsiq_site&utm_medium=resources&utm_campaign=ft_resources" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:no-underline">View the app on the Atlassian Marketplace<span className="sr-only"> (opens in a new tab)</span></a>.
      </p>
    </main>
  );
}
