/**
 * For the rehearsal without a backup: fill a database, as it was before books had owners (migration 0013),
 * with a made-up library of any size. The same size always gives the same library, but for its ids.
 */
import type postgres from 'postgres';

const WORDS =
  `sea ship whale sail wind captain harbour island storm anchor deck rope lantern compass star night morning
river bridge village market baker letter window garden stone road forest hill winter summer rain snow field
horse dog bird boat hand eye voice song story book page paper ink table chair door house room fire kitchen
bread salt apple silver gold copper glass clock tower bell church school teacher child mother father sister
brother friend stranger king queen soldier doctor sailor farmer painter singer thief judge walk run speak
listen write read carry build break mend open close begin end quiet loud bright dark cold warm heavy light old
young small great narrow wide deep shallow early late first last north south east west`.split(
    /\s+/,
  );

/** Books with an author; four in ten also have an audiobook, and most of these a transcript or read-along. */
export async function makeLibrary(sql: postgres.Sql, books: number): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`select setseed(0.42)`;
    await tx`create temp table words on commit drop as
      select w, i::int from unnest(${WORDS}::text[]) with ordinality as x (w, i)`;
    // `n` words that look picked at random, and are the same every time.
    await tx.unsafe(`create function pg_temp.say(seed int, n int) returns text language sql stable as $$
      select string_agg(w.w, ' ' order by g) from generate_series(1, n) g
        join words w on w.i = 1 + (hashint8(seed::bigint * 1009 + g)::bigint & 2147483647) % ${WORDS.length} $$`);
    // (With the digits that make it a valid version 4 one.)
    const id = (kind: string, n: string) =>
      `overlay(overlay(md5('${kind}' || ${n}) placing '4' from 13) placing '8' from 17)::uuid`;
    const q = (text: string) => tx.unsafe(text);

    await q(`insert into users (id, name, email, password_hash, created_at)
      values (${id('user', "'1'")}, 'Ishmael', 'ishmael@example.test', 'x', now() - interval '400 days')`);
    await q(`insert into sources (id, path, kind, label) values
      (${id('source', "'1'")}, 'ebooks', 'folder', 'Ebooks'), (${id('source', "'2'")}, 'audio', 'folder', 'Audiobooks')`);
    const authors = Math.max(1, Math.round(books / 3));
    await q(`insert into authors (id, name, sort_name, norm_name)
      select ${id('author', 'n')}, initcap(pg_temp.say(n, 2)) || ' ' || n, initcap(pg_temp.say(n, 1)) || ' ' || n, 'author ' || n
      from generate_series(1, ${authors}) n`);
    await q(`insert into books (id, title, sort_title, norm_title, norm_author, description, series_name, series_index,
        folder, cover_color, created_at, deleted_at)
      select ${id('book', 'n')}, t, t, lower(t), 'author ' || 1 + n % ${authors}, pg_temp.say(n + 7, 40),
        case when n % 5 = 0 then 'Series ' || n / 25 end, case when n % 5 = 0 then n / 5 % 5 end,
        'Author/' || n, '#333333', now() - n * interval '1 hour', case when n % 100 = 0 then now() - n * interval '1 minute' end
      from (select n, initcap(pg_temp.say(n + 100000, 3)) || ' ' || n as t from generate_series(1, ${books}) n) x`);
    await q(`insert into book_authors (book_id, author_id)
      select ${id('book', 'n')}, ${id('author', `1 + n % ${authors}`)} from generate_series(1, ${books}) n`);

    // An ebook each, a second one for one in ten, and audiobooks.
    const chapters = `(select jsonb_agg(jsonb_build_object('index', c, 'title', 'Chapter ' || c + 1, 'startMs', c * 600000,
      'endMs', (c + 1) * 600000)) from generate_series(0, 19) c)`;
    const toc = `(select jsonb_agg(jsonb_build_object('label', 'Chapter ' || c + 1, 'href', 'c' || c || '.xhtml', 'level', 0))
      from generate_series(0, 19) c)`;
    const spine = `(select jsonb_agg(jsonb_build_object('label', 'Chapter ' || c + 1, 'href', 'c' || c || '.xhtml', 'chars', 9000))
      from generate_series(0, 19) c)`;
    for (const [kind, every, medium, format] of [
      ['ebook', '1', 'ebook', 'epub'],
      ['second', '10', 'ebook', 'pdf'],
      ['audio', '5', 'audiobook', 'm4b'],
      ['narrated', '5', 'audiobook', 'mp3'],
    ] as const) {
      const audio = medium === 'audiobook';
      const only = `where n % ${every} = ${kind === 'narrated' ? 2 : 0}`;
      await q(`insert into editions (id, book_id, kind, format, title, narrators, duration_ms, size_bytes, toc, chapters, spine,
          source_id, provenance, content_hash)
        select ${id(kind, 'n')}, b.id, '${medium}', '${format}', b.title, ${audio ? `'{Pip}'` : `'{}'`}, ${audio ? 12_000_000 : 'null'},
          1000000 + n, ${audio ? `'[]'` : toc}, ${audio ? chapters : `'[]'`}, ${audio ? `'[]'` : spine},
          ${id('source', audio ? "'2'" : "'1'")}, '{"madeBy": "import"}', '${kind}' || n
        from generate_series(1, ${books}) n join books b on b.id = ${id('book', 'n')} ${only}`);
      await q(`insert into files (id, edition_id, name, rel_path, size_bytes, mime, sha256, duration_ms, start_ms)
        select ${id(`${kind} file`, 'n')}, ${id(kind, 'n')}, n || '.${format}', n || '.${format}', 1000000 + n,
          '${audio ? 'audio/mp4' : 'application/epub+zip'}', md5('${kind}' || n), ${audio ? 12_000_000 : 'null'}, 0
        from generate_series(1, ${books}) n ${only}`);
    }
    // Which one opens: chosen for the books with two.
    await q(
      `update books b set preferred_ebook_id = e.id from editions e where e.book_id = b.id and e.format = 'pdf'`,
    );
    await q(
      `update books b set preferred_audiobook_id = e.id from editions e where e.book_id = b.id and e.format = 'mp3'`,
    );
    // (Every book has a word that no other has.)
    const paragraphs = Math.min(400, Math.max(40, Math.round(360_000 / books)));
    await q(`insert into text_segments (edition_id, spine_index, spine_href, para, chapter_label, text)
      select ${id('ebook', 'n')}, p % 20, 'c' || p % 20 || '.xhtml', p, 'Chapter ' || p % 20 + 1,
        pg_temp.say(n * 401 + p, 35) || case when p = 7 then ' zz' || translate(n::text, '0123456789', 'abcdefghij') || 'quill' else '' end
      from generate_series(1, ${books}) n, generate_series(0, ${paragraphs - 1}) p`);

    // Reading: a place in one of three books, shelves, cards with reviews, notes, transcripts and read-along.
    await q(`insert into progress (edition_id, locator, fraction, label, updated_at, device)
      select e.id, jsonb_build_object('editionId', e.id, 'fraction', f), f, 'Chapter 1', now() - n * interval '3 hours' - case when e.kind = 'audiobook' then interval '20 minutes' else '0' end
          - case when e.format in ('mp3', 'pdf') then interval '5 minutes' else '0' end, 'Phone'
      from (select n, (n % 100) / 100.0 as f from generate_series(1, ${books}) n where n % 3 = 0) x
        join editions e on e.book_id = ${id('book', 'n')}`);
    await q(
      `insert into shelves (id, name) select ${id('shelf', 'n')}, 'Shelf ' || n from generate_series(1, 12) n`,
    );
    await q(`insert into shelf_books (shelf_id, book_id) select ${id('shelf', '1 + n % 12')}, ${id('book', 'n')}
      from generate_series(1, ${books}) n where n % 2 = 0`);
    await q(`insert into decks (id, book_id) select ${id('deck', 'n')}, ${id('book', 'n')}
      from generate_series(1, ${books}) n where n % 4 = 0`);
    await q(`insert into cards (id, deck_id, book_id, question, answer, state, due, stability, difficulty, reps, created_at)
      select ${id('card', "n || '-' || c")}, ${id('deck', 'n')}, ${id('book', 'n')}, pg_temp.say(n + c, 8) || '?', pg_temp.say(n - c, 12),
        c % 4, now() + (c - 10) * interval '1 day', c % 4 * 2.5, case when c % 4 = 0 then 0 else 5 end, c % 4,
        now() - (n * 20 + c) * interval '1 minute'
      from generate_series(1, ${books}) n, generate_series(1, 20) c where n % 4 = 0`);
    await q(`insert into card_reviews (card_id, kind, rating, state_before, prev, duration_ms, reviewed_at)
      select id, 'review', 3, 0, '{"state": 0}', 2000, now() - interval '1 day' * (row_number() over (order by id) % 60)
      from cards where state > 0`);
    await q(`insert into needs_look (book_id, kind, title, reason, source_label, action)
      select id, 'duplicate', title, 'Looks like a second copy', 'Ebooks', 'merge' from books order by id limit ${Math.ceil(books / 50)}`);
    for (const [kind, format, only, sources] of [
      ['summary', 'markdown', 'n % 6 = 0', id('ebook', 'n')],
      ['transcript', 'json', 'n % 5 = 0', id('audio', 'n')],
      ['read_along', 'json', 'n % 5 = 2', `${id('narrated', 'n')}, ${id('ebook', 'n')}`],
    ] as const) {
      const body =
        kind === 'summary'
          ? 'pg_temp.say(n, 200)'
          : kind === 'transcript'
            ? `'{"segments":[{"startMs":0,"endMs":900,"text":"The sea."}]}'`
            : `'{"granularity":"paragraph","coverage":1,"spans":[{"href":"c0.xhtml","para":0,"startMs":0,"endMs":900}]}'`;
      await q(`insert into derived_items (id, book_id, kind, title, scope, sources)
        select ${id(kind, 'n')}, ${id('book', 'n')}, '${kind}', '${kind}',
          ${kind === 'transcript' ? `jsonb_build_object('editionId', ${sources})` : `'{}'`}, array[${sources}]
        from generate_series(1, ${books}) n where ${only}`);
      await q(`insert into derived_versions (item_id, version, provenance, format, body, size_bytes)
        select ${id(kind, 'n')}, 1, '{"madeBy": "librarian", "agent": "Agent"}', '${format}', ${body}, 100
        from generate_series(1, ${books}) n where ${only}`);
    }
    await q(
      `insert into settings (key, value) values ('newCardsPerDay', '15'), ('theme', '"dark"')`,
    );
  });
}

/**
 * One more person, once books have owners: every twentieth edition is theirs, on a book that is shared, and they
 * have places and a shelf. (Nothing in the app can do this yet.)
 */
export async function addSomeone(sql: postgres.Sql): Promise<{ editions: number; id: string }> {
  return sql.begin(async (tx) => {
    const [u] = await tx<{ id: string }[]>`
      insert into users (name, email, password_hash, role) values ('Pip', ${`pip-${Date.now()}@example.test`}, 'x', 'member') returning id`;
    const theirs = await tx<{ id: string }[]>`
      update editions set added_by = ${u!.id}::uuid, shared_at = now() where id in (
        select id from (select id, row_number() over (order by md5(id::text)) as n from editions) x where n % 20 = 0)
      returning id`;
    await tx`update books set shared_at = now() where id in
      (select book_id from editions where added_by is not null)`;
    await tx`insert into progress (user_id, edition_id, locator, fraction, label, updated_at)
      select ${u!.id}::uuid, edition_id, locator, fraction, label, updated_at from progress
      where edition_id in (select e.id from editions e join books b on b.id = e.book_id where b.shared_at is not null)`;
    const [s] = await tx<{ id: string }[]>`
      insert into shelves (user_id, name) values (${u!.id}::uuid, 'Theirs') returning id`;
    await tx`insert into shelf_books (shelf_id, book_id)
      select ${s!.id}::uuid, id from books where shared_at is not null`;
    return { editions: theirs.length, id: u!.id };
  });
}
