/**
 * For the rehearsal without a backup: fill a database, as it was before cards had owners (migration 0014), with
 * one person's made-up library of any size. The same size always gives the same library, but for its ids.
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
    const me = id('user', "'1'");

    await q(`insert into users (id, name, email, password_hash, role, created_at)
      values (${me}, 'Ishmael', 'ishmael@example.test', 'x', 'owner', now() - interval '400 days')`);
    await q(`insert into sources (id, user_id, path, kind, label) values
      (${id('source', "'1'")}, ${me}, 'ebooks', 'folder', 'Ebooks'), (${id('source', "'2'")}, ${me}, 'audio', 'folder', 'Audiobooks')`);
    const authors = Math.max(1, Math.round(books / 3));
    await q(`insert into authors (id, name, sort_name, norm_name)
      select ${id('author', 'n')}, initcap(pg_temp.say(n, 2)) || ' ' || n, initcap(pg_temp.say(n, 1)) || ' ' || n, 'author ' || n
      from generate_series(1, ${authors}) n`);
    await q(`insert into books (id, owner_id, title, sort_title, norm_title, norm_author, description, series_name, series_index,
        folder, cover_color, created_at, deleted_at)
      select ${id('book', 'n')}, ${me}, t, t, lower(t), 'author ' || 1 + n % ${authors}, pg_temp.say(n + 7, 40),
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
          source_id, provenance, content_hash, created_at)
        select ${id(kind, 'n')}, b.id, '${medium}', '${format}', b.title, ${audio ? `'{Pip}'` : `'{}'`}, ${audio ? 12_000_000 : 'null'},
          1000000 + n, ${audio ? `'[]'` : toc}, ${audio ? chapters : `'[]'`}, ${audio ? `'[]'` : spine},
          ${id('source', audio ? "'2'" : "'1'")}, '{"madeBy": "import"}', '${kind}' || n,
          now() - n * interval '1 minute' + interval '${every} seconds'
        from generate_series(1, ${books}) n join books b on b.id = ${id('book', 'n')} ${only}`);
      await q(`insert into files (id, edition_id, name, rel_path, size_bytes, mime, sha256, duration_ms, start_ms)
        select ${id(`${kind} file`, 'n')}, ${id(kind, 'n')}, n || '.${format}', n || '.${format}', 1000000 + n,
          '${audio ? 'audio/mp4' : 'application/epub+zip'}', md5('${kind}' || n), ${audio ? 12_000_000 : 'null'}, 0
        from generate_series(1, ${books}) n ${only}`);
    }
    // Which one opens: chosen for the books with two.
    await q(`insert into user_books (user_id, book_id, preferred_ebook_id, preferred_audiobook_id)
      select ${me}, book_id, (array_agg(id) filter (where format = 'pdf'))[1], (array_agg(id) filter (where format = 'mp3'))[1]
      from editions where format in ('pdf', 'mp3') group by book_id`);
    // (Every book has a word that no other has.)
    const paragraphs = Math.min(400, Math.max(40, Math.round(360_000 / books)));
    await q(`insert into text_segments (edition_id, spine_index, spine_href, para, chapter_label, text)
      select ${id('ebook', 'n')}, p % 20, 'c' || p % 20 || '.xhtml', p, 'Chapter ' || p % 20 + 1,
        pg_temp.say(n * 401 + p, 35) || case when p = 7 then ' zz' || translate(n::text, '0123456789', 'abcdefghij') || 'quill' else '' end
      from generate_series(1, ${books}) n, generate_series(0, ${paragraphs - 1}) p`);

    // Reading: a place in one of three books, shelves, cards with reviews, notes, transcripts and read-along.
    await q(`insert into progress (user_id, edition_id, locator, fraction, label, updated_at, device)
      select ${me}, e.id, jsonb_build_object('editionId', e.id, 'fraction', f), f, 'Chapter 1', now() - n * interval '3 hours' - case when e.kind = 'audiobook' then interval '20 minutes' else '0' end
          - case when e.format in ('mp3', 'pdf') then interval '5 minutes' else '0' end, 'Phone'
      from (select n, (n % 100) / 100.0 as f from generate_series(1, ${books}) n where n % 3 = 0) x
        join editions e on e.book_id = ${id('book', 'n')}`);
    await q(`insert into shelves (id, user_id, name)
      select ${id('shelf', 'n')}, ${me}, 'Shelf ' || n from generate_series(1, 12) n`);
    await q(`insert into shelf_books (shelf_id, book_id) select ${id('shelf', '1 + n % 12')}, ${id('book', 'n')}
      from generate_series(1, ${books}) n where n % 2 = 0`);
    await q(`insert into decks (id, book_id) select ${id('deck', 'n')}, ${id('book', 'n')}
      from generate_series(1, ${books}) n where n % 4 = 0`);
    // Cards in every state, one in eleven put aside.
    await q(`insert into cards (id, deck_id, book_id, question, answer, source, suspended, state, due, stability, difficulty,
        scheduled_days, learning_steps, reps, lapses, last_review, created_at)
      select ${id('card', "n || '-' || c")}, ${id('deck', 'n')}, ${id('book', 'n')}, pg_temp.say(n + c, 8) || '?', pg_temp.say(n - c, 12),
        case when c % 2 = 0 then jsonb_build_object('label', 'Chapter 1', 'locator', jsonb_build_object('editionId', ${id('ebook', 'n')})) end,
        (n + c) % 11 = 0, s, now() + (c - 10) * interval '1 day' + n * interval '1 second', s * (2.5 + n / 7.0 + c / 13.0),
        case when s = 0 then 0 else 5 + c / 17.0 end, s * c, s % 2, case when s = 0 then 0 else 1 + (n + c) % 7 end,
        case when s = 3 then 1 + c % 3 else 0 end, case when s > 0 then now() - c * interval '1 day' end,
        now() - (n * 20 + c) * interval '1 minute'
      from (select n, c, c % 4 as s from generate_series(1, ${books}) n, generate_series(1, 20) c where n % 4 = 0) x`);
    // As many reviews as each says it has had, spread over months; one in nine was taken back.
    await q(`insert into card_reviews (card_id, kind, rating, state_before, prev, duration_ms, reviewed_at)
      select id, 'review', 1 + (reps + r) % 4, before, jsonb_build_object('state', before, 'due', '2026-01-01T00:00:00.000Z',
          'stability', r * 1.5, 'difficulty', 5, 'scheduledDays', r, 'learningSteps', 0, 'reps', r - 1, 'lapses', 0, 'lastReview', null),
        1000 + r * 700, last_review - (reps - r) * interval '9 days'
      from (select c.*, r, case when r = 1 then 0 when r = 2 then 1 else 2 + (r + reps) % 2 end as before
        from cards c, generate_series(1, c.reps) r) x order by 7, 1`);
    await q(`insert into card_reviews (card_id, kind, voids_id, reviewed_at)
      select card_id, 'void', id, reviewed_at + interval '5 seconds' from card_reviews where id % 9 = 0 order by id`);
    await q(`insert into needs_look (user_id, book_id, kind, title, reason, source_label, action)
      select ${me}, id, 'duplicate', title, 'Looks like a second copy', 'Ebooks', 'merge' from books order by id limit ${Math.ceil(books / 50)}`);
    // Two finished scans, since agents are told in words what one found: the first, by itself, nothing, and the second
    // all that it can say. (A second copy of a book that may be the same as another, a file without a title, and more.)
    await q(`insert into jobs (id, kind, status, progress, label, user_id, result, created_at, started_at, finished_at)
      select ${id('job', 'n')}, 'scan', 'done', 1, 'Scanning Ebooks', case when n = 2 then ${me} end, result,
        now() - n * interval '1 day', now() - n * interval '1 day', now() - n * interval '1 day' + interval '1 minute'
      from (values (1, '{"added": [], "addedCount": 0, "copies": 0, "unreadable": 0}'::jsonb),
        (2, jsonb_build_object('added', jsonb_build_array(
            jsonb_build_object('bookId', ${id('book', "'10'")}, 'editionId', ${id('second', "'10'")}, 'newBook', false,
              'secondCopy', true, 'maybeSameAs', ${id('book', "'1'")}),
            jsonb_build_object('bookId', ${id('book', "'1'")}, 'editionId', ${id('ebook', "'1'")}, 'newBook', true,
              'secondCopy', false, 'noTitle', true)),
          'addedCount', 5, 'copies', 2, 'unreadable', 1, 'forOthers', 1))) x (n, result)`);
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
    await q(`insert into user_settings (user_id, key, value)
      values (${me}, 'newCardsPerDay', '15'), (${me}, 'theme', '"dark"')`);
  });
}

/**
 * What there is when others are here too, added to the made-up library on the version before: some of the owner's
 * books are shared, someone else shares a book, has one of their own, and added a file to one of the owner's; the
 * shared library has a shelf (since 0019); and what needs a look names the second copy. Answers have fields for each
 * of these that they leave out otherwise, and only what is answered can be compared.
 */
export async function addOthers(sql: postgres.Sql): Promise<void> {
  await sql.begin(async (tx) => {
    const [me] = await tx<{ id: string }[]>`select id from users order by created_at, id limit 1`;
    const [other] = await tx<{ id: string }[]>`
      insert into users (name, email, password_hash, role) values ('Queequeg', 'queequeg@example.test', 'x', 'member')
      returning id`;
    // (By title: ids are new each time.)
    await tx`update books set shared_at = now() - interval '5 days' where id in (
      select id from (select id, row_number() over (order by title) as n from books) x where n % 4 = 0)`;
    // Two books, shared and not, each with an ebook; and a file on a shared book of the owner's.
    for (const [title, shared] of [
      ['A Harpoon', true],
      ['An Idol', false],
    ] as const) {
      const [book] = await tx<{ id: string }[]>`
        insert into books (owner_id, title, sort_title, norm_title, norm_author, folder, cover_color, shared_at)
        values (${other!.id}::uuid, ${title}, ${title}, ${title.toLowerCase()}, 'author 1', ${`Author/${title}`}, '#333333',
          ${shared ? tx`now()` : null}) returning id`;
      await addEbook(tx, book!.id, title);
      await tx`insert into decks (book_id, owner_id) values (${book!.id}::uuid, ${other!.id}::uuid)`;
    }
    const [mine] = await tx<{ id: string }[]>`
      select id from books where shared_at is not null and deleted_at is null and owner_id = ${me!.id}::uuid order by title limit 1`;
    const added = await addEbook(tx, mine!.id, 'Another copy');
    await tx`update editions set added_by = ${other!.id}::uuid, shared_at = now() where id = ${added}::uuid`;

    const [shelves] = await tx<
      { shared: boolean }[]
    >`select exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'shelves' and column_name = 'made_by') as shared`;
    if (shelves!.shared) {
      const [shelf] = await tx<{ id: string }[]>`
        insert into shelves (name, made_by) values ('For everyone', ${me!.id}::uuid) returning id`;
      await tx`insert into shelf_books (shelf_id, book_id) select ${shelf!.id}::uuid, id from books where shared_at is not null`;
    }
    // Its files are in a bucket: the rehearsal joins, splits and deletes only such books, as it has no files on disk.
    await tx`update files set object_key = 'made-up/' || id where object_key is null`;
    await tx`update needs_look n set edition_id = (select e.id from editions e where e.book_id = n.book_id order by e.created_at, e.id limit 1)
      where kind = 'duplicate'`;
  });
}

async function addEbook(tx: postgres.TransactionSql, book: string, title: string) {
  const [e] = await tx<{ id: string }[]>`
    insert into editions (book_id, kind, format, title, size_bytes, provenance, content_hash)
    values (${book}::uuid, 'ebook', 'epub', ${title}, 1000, '{"madeBy": "import"}', ${title}) returning id`;
  await tx`insert into files (edition_id, name, rel_path, size_bytes, mime, sha256)
    values (${e!.id}::uuid, ${`${title}.epub`}, ${`${title}.epub`}, 1000, 'application/epub+zip', md5(${title}))`;
  return e!.id;
}

/**
 * One more person, on this version: every twentieth edition is theirs, on a book that is shared, and they have
 * places and a shelf. They study the shared books' decks, and have a deck of their own, shared too, on every other
 * one. (Nothing in the app can do this yet.)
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
    await tx`update decks d set shared_at = now() from books b where b.id = d.book_id and b.shared_at is not null`;
    await tx`insert into card_states (user_id, card_id, state, due, stability, difficulty, reps, last_review)
      select ${u!.id}::uuid, c.id, 2, now() + interval '3 days', 4, 5, 3, now() from cards c join decks d on d.id = c.deck_id
      where d.shared_at is not null`;
    await tx`insert into card_reviews (user_id, card_id, kind, rating, state_before, prev, duration_ms, reviewed_at)
      select user_id, card_id, 'review', 3, 2, '{}', 900, now() - r * interval '7 days' from card_states, generate_series(1, 3) r
      where user_id = ${u!.id}::uuid`;
    await tx`insert into decks (book_id, owner_id, shared_at)
      select book_id, ${u!.id}::uuid, now() from (
        select id as book_id, row_number() over (order by id) as n from books where shared_at is not null) x where n % 2 = 0`;
    await tx`insert into cards (deck_id, book_id, question, answer)
      select id, book_id, 'Pip’s ' || n || '?', 'Yes' from decks, generate_series(1, 10) n where owner_id = ${u!.id}::uuid`;
    return { editions: theirs.length, id: u!.id };
  });
}
