"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DOCS, sectionText, type DocSection } from "@/lib/docs";
import { useScrollSpy } from "@/lib/useScrollSpy";

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Wraps every match of `q` in a <mark>. */
function highlight(text: string, q: string): ReactNode {
  if (!q) return text;
  const parts = text.split(new RegExp(`(${escapeRe(q)})`, "gi"));
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="doc-mark">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

/** True when a key press happens inside a text field, so shortcuts stay out of the way. */
function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

function groupSections(sections: DocSection[]): [string, DocSection[]][] {
  const groups = new Map<string, DocSection[]>();
  for (const s of sections) groups.set(s.group, [...(groups.get(s.group) ?? []), s]);
  return [...groups.entries()];
}

export function DocsView() {
  const [query, setQuery] = useState("");
  const [shortcut, setShortcut] = useState("Ctrl K");
  const searchRef = useRef<HTMLInputElement>(null);

  const q = query.trim();
  const matches = useMemo(() => {
    const needle = q.toLowerCase();
    return needle ? DOCS.filter((s) => sectionText(s).toLowerCase().includes(needle)) : DOCS;
  }, [q]);
  const groups = groupSections(matches);

  // Shortcut hint for the platform, and "/" or Cmd/Ctrl+K to jump to the search box.
  useEffect(() => {
    if (/Mac|iPhone|iPad/.test(navigator.platform)) setShortcut("⌘K");
    const onKey = (e: KeyboardEvent) => {
      const cmdK = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k";
      if (cmdK || (e.key === "/" && !isTyping(e.target))) {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Highlight the section being read; a click in the table of contents wins until its scroll ends.
  const matchIds = useMemo(() => matches.map((s) => s.id), [matches]);
  const { active, lock } = useScrollSpy(matchIds, 120);

  return (
    <div className="grid gap-6 md:grid-cols-[260px_1fr] md:items-start">
      <aside className="flex flex-col gap-4 md:sticky md:top-6 md:max-h-[calc(100vh-3rem)] md:overflow-y-auto">
        <div className="relative">
          <label htmlFor="docs-search" className="sr-only">
            Search the docs
          </label>
          <input
            id="docs-search"
            ref={searchRef}
            type="search"
            className="field w-full py-2 pr-16 pl-3 text-sm"
            placeholder="Search the docs"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuery("");
                e.currentTarget.blur();
              }
            }}
            autoComplete="off"
            spellCheck={false}
          />
          <kbd className="kbd pointer-events-none absolute top-1/2 right-2 -translate-y-1/2" aria-hidden="true">
            {shortcut}
          </kbd>
        </div>
        <div className="text-xs text-ink-2" aria-live="polite">
          {q ? `${matches.length} of ${DOCS.length} sections match` : `${DOCS.length} sections. Press ${shortcut} or / to search.`}
        </div>
        <nav aria-label="Table of contents" className="flex flex-col gap-3 text-sm">
          {groups.map(([group, sections]) => (
            <div key={group}>
              <div className="mb-1 px-2 text-xs font-semibold tracking-wide text-ink-2 uppercase">{group}</div>
              <ul className="flex flex-col gap-0.5">
                {sections.map((s) => (
                  <li key={s.id}>
                    <a
                      href={`#${s.id}`}
                      aria-current={active === s.id ? "location" : undefined}
                      onClick={() => lock(s.id)}
                      className={`block rounded-md px-2 py-1 ${active === s.id ? "bg-selected font-medium text-accent" : "text-ink-2 hover:bg-surface-2 hover:text-ink"}`}
                    >
                      {highlight(s.title, q)}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </aside>

      <article className="rounded-xl border border-line bg-surface px-5 py-6 sm:px-8">
        <div className="mb-6 flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="text-2xl font-semibold">Crypto Tax docs</h1>
          <Link href="/" className="text-sm">
            Back to the app
          </Link>
        </div>
        {matches.length === 0 ? (
          <p className="text-sm text-ink-2">
            No results for &ldquo;{q}&rdquo;. Try another word, or press Esc to clear the search.
          </p>
        ) : (
          groups.map(([group, sections]) => (
            <div key={group} className="mb-8 last:mb-0">
              <h2 className="mb-3 border-b border-line pb-2 text-lg font-semibold">{group}</h2>
              {sections.map((s) => (
                <section key={s.id} id={s.id} className="mb-5 scroll-mt-6 last:mb-0">
                  <h3 className="mb-1.5 text-[15px] font-semibold">{highlight(s.title, q)}</h3>
                  {s.blocks.map((b, i) =>
                    "p" in b ? (
                      <p key={i} className="mb-2 text-sm leading-relaxed text-ink-2">
                        {highlight(b.p, q)}
                      </p>
                    ) : (
                      <ul key={i} className="mb-2 list-disc space-y-1 pl-5 text-sm leading-relaxed text-ink-2">
                        {b.list.map((item) => (
                          <li key={item}>{highlight(item, q)}</li>
                        ))}
                      </ul>
                    ),
                  )}
                </section>
              ))}
            </div>
          ))
        )}
      </article>
    </div>
  );
}
