import { createContext, useContext, useMemo } from 'react';
import { BookOpen } from 'lucide-react';
import {
  CITE_SCHEME,
  inlineText,
  parseMarkdown,
  quotesIn,
  type MdBlock,
  type MdInline,
} from '@carrel/shared';

type OnCite = (code: string, quotes: string[]) => void;
/** Opens a citation; without it (outside the librarian) a citation is plain words. */
const Cite = createContext<OnCite | undefined>(undefined);
/** The paragraph a citation is in: what it quotes gets underlined in the book. */
const Around = createContext('');

/** Renders summaries and notes. The parser returns data, not HTML, so nothing in the text runs as markup. */
export function Markdown({ text, onCite }: { text: string; onCite?: OnCite }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <Cite.Provider value={onCite}>
      <div className="flex max-w-[68ch] flex-col gap-4" data-testid="markdown">
        {blocks.map((b, i) => (
          <Block key={i} b={b} />
        ))}
      </div>
    </Cite.Provider>
  );
}

function Block({ b }: { b: MdBlock }) {
  switch (b.t) {
    case 'h': {
      // The page title is the h1, so Markdown headings start at h2.
      const Tag = `h${Math.min(6, b.level + 1)}` as 'h2';
      const cls =
        b.level === 1
          ? 'text-title'
          : b.level === 2
            ? 'mt-2 text-heading'
            : 'mt-1 text-body-strong';
      return (
        <Tag className={cls}>
          <Inline c={b.c} />
        </Tag>
      );
    }
    case 'p':
      return (
        <Around.Provider value={inlineText(b.c)}>
          <p className="text-body break-words">
            <Inline c={b.c} />
          </p>
        </Around.Provider>
      );
    case 'list': {
      const items = b.items.map((it, i) => (
        <li key={i} className="pl-1 [&>*+*]:mt-2">
          {it.map((x, k) => (
            <Block key={k} b={x} />
          ))}
        </li>
      ));
      return b.ordered ? (
        <ol className="flex list-decimal flex-col gap-2 pl-6" start={b.start}>
          {items}
        </ol>
      ) : (
        <ul className="flex list-disc flex-col gap-2 pl-6">{items}</ul>
      );
    }
    case 'quote':
      return (
        <blockquote className="flex flex-col gap-3 border-l-4 border-border pl-4 text-text-muted">
          {b.c.map((x, k) => (
            <Block key={k} b={x} />
          ))}
        </blockquote>
      );
    case 'code':
      return (
        <pre className="overflow-x-auto rounded-[12px] bg-surface-2 px-4 py-3 text-caption">
          <code>{b.v}</code>
        </pre>
      );
    case 'hr':
      return <hr className="divider" />;
  }
}

function Inline({ c }: { c: MdInline[] }) {
  return (
    <>
      {c.map((x, i) => {
        switch (x.t) {
          case 'text':
            return <span key={i}>{x.v}</span>;
          case 'strong':
            return (
              <strong key={i} className="font-semibold">
                <Inline c={x.c} />
              </strong>
            );
          case 'em':
            return (
              <em key={i}>
                <Inline c={x.c} />
              </em>
            );
          case 'code':
            return (
              <code key={i} className="rounded bg-surface-2 px-1 text-[0.92em]">
                {x.v}
              </code>
            );
          case 'link':
            if (x.href.startsWith(CITE_SCHEME))
              return (
                <Citation key={i} code={x.href.slice(CITE_SCHEME.length)} label={inlineText(x.c)} />
              );
            return (
              <a
                key={i}
                href={x.href}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="text-primary underline"
              >
                <Inline c={x.c} />
              </a>
            );
          case 'br':
            return <br key={i} />;
        }
      })}
    </>
  );
}

function Citation({ code, label }: { code: string; label: string }) {
  const onCite = useContext(Cite);
  const around = useContext(Around);
  if (!onCite) return <span>{label}</span>;
  return (
    <button
      type="button"
      className="mx-0.5 inline-flex max-w-full items-center gap-1 rounded-full bg-tonal px-2.5 align-baseline text-caption text-text hover:brightness-95 dark:hover:brightness-125"
      title={`Open the book at ${label}`}
      onClick={() => onCite(code, quotesIn(around))}
      data-testid="citation"
    >
      <BookOpen size={14} strokeWidth={2} className="flex-none text-primary" aria-hidden />
      <span className="truncate">{label}</span>
    </button>
  );
}
