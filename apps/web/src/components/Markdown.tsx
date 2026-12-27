import { createContext, useContext, useMemo, type ComponentType, type ReactNode } from 'react';
import { parseMarkdown, type MdBlock, type MdInline } from '@carrel/shared';

type MdLink = ComponentType<{ href: string; children: ReactNode }>;

const LinkAs = createContext<MdLink>(({ href, children }) => (
  <a
    href={href}
    target="_blank"
    rel="noopener noreferrer nofollow"
    className="text-primary underline"
  >
    {children}
  </a>
));

/**
 * Renders summaries, notes and what the agent writes. The parser returns data, not HTML, so nothing in the text runs as
 * markup or is loaded. `link` shows its links in another way.
 */
export function Markdown({ text, link }: { text: string; link?: MdLink }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  const body = (
    <div className="flex max-w-[68ch] flex-col gap-4" data-testid="markdown">
      {blocks.map((b, i) => (
        <Block key={i} b={b} />
      ))}
    </div>
  );
  return link ? <LinkAs value={link}>{body}</LinkAs> : body;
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
        <p className="text-body break-words">
          <Inline c={b.c} />
        </p>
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
  const Link = useContext(LinkAs);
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
            return (
              <Link key={i} href={x.href}>
                <Inline c={x.c} />
              </Link>
            );
          case 'br':
            return <br key={i} />;
        }
      })}
    </>
  );
}
