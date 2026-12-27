/** What the path of a link to Carrel opens on the phone. (Such as `/read/…?href=…`: the links that agents get.) */
export function answerPage(path: string) {
  const { pathname, searchParams } = new URL(path, 'http://carrel');
  const [, first, second, third, fourth] = pathname.split('/');
  const q = (name: string) => searchParams.get(name) ?? undefined;
  if (first === 'read')
    return { opens: 'reader' as const, edition: second!, href: q('href'), q: q('q') };
  if (first === 'listen')
    return { opens: 'player' as const, edition: second!, at: Number(q('at') ?? NaN) };
  const [pathnameHere, id] =
    first === 'study'
      ? (['/deck/[id]', third!] as const)
      : third === 'notes' && fourth
        ? (['/notes/[id]', fourth] as const)
        : (['/book/[id]', second!] as const);
  return { opens: 'page' as const, to: { pathname: pathnameHere, params: { id } } };
}
