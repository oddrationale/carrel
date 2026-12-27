import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Ellipsis, Headphones, StickyNote } from 'lucide-react';
import type { FoundHighlight, Passage, SelectionEvent } from '@carrel/reader';
import {
  HIGHLIGHT_COLORS,
  highlightsIn,
  highlightsToDraw,
  newAnswerId,
  newHighlight,
  placeMoved,
  saveHighlight,
  TEXT_NOT_FOUND,
  type HighlightDraft,
  type HighlightLook,
  type SelectedText,
  type SentHighlight,
} from '@carrel/client';
import type { Highlight, HighlightColor, HighlightLocator } from '@carrel/shared';
import { highlightColors } from '@carrel/ui-tokens';
import { api, qk, queryClient } from '../lib/api';
import { meQuery } from '../lib/places';
import { pct } from '../lib/format';
import { isIOS } from '../lib/ios';
import { failed, MarkDialog, updateList } from './MarkDialog';
import { useSnack } from './Snackbar';
import type { Pal } from './reader-parts';

const sameText = (h: HighlightDraft, { highlight: { locator } }: SelectedText) =>
  JSON.stringify(h.locator) === JSON.stringify(locator);

/** (In a PDF the page says enough.) */
const whereOf = (h: HighlightDraft) =>
  h.moved === 'not_found'
    ? TEXT_NOT_FOUND
    : [h.label, 'cfi' in h.locator && `${pct(h.fraction)}%`].filter(Boolean).join(' · ');

interface Finds {
  findHighlights(passages: Passage[]): Promise<FoundHighlight<HighlightLocator>[]>;
}

/** The highlights of the ebook that is open. `ready`: the reader can look for those that came from another one. */
export function useHighlights(editionId: string, reader: RefObject<Finds | null>, ready: boolean) {
  const say = useSnack();
  const userId = useQuery(meQuery).data?.user?.id;
  const all = useQuery({
    queryKey: qk.highlights,
    queryFn: async () => (await api.highlights())!.highlights,
  });
  const list = useMemo(() => highlightsIn(all.data ?? [], editionId), [all.data, editionId]);
  const drawn = useMemo(() => highlightsToDraw(list), [list]);
  const [editing, setEditing] = useState<HighlightDraft | null>(null);
  const [adding, setAdding] = useState(false);
  const sent = useRef<SentHighlight | null>(null);

  const keep = (saved: Highlight[]) =>
    updateList<Highlight>(qk.highlights, (old) => [
      ...old.filter((x) => !saved.some((h) => h.id === x.id)),
      ...saved,
    ]);

  const looked = useRef('');
  useEffect(() => {
    if (!ready || !userId || !reader.current || looked.current === editionId) return;
    if (!list.some((h) => h.moved === 'unchecked')) return;
    looked.current = editionId;
    placeMoved(list, {
      find: (moved) => reader.current!.findHighlights(moved),
      save: (id, place) => api.placeHighlight(id, { userId, editionId, place }),
    }).then(keep, () => {});
  }, [ready, userId, editionId, list]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (h: HighlightDraft, look: HighlightLook) => {
    const saved = await saveHighlight(h, look, {
      sent: sent.current,
      keep: (change) => void (sent.current = change),
      put: (id, body) => api.putHighlight(id, { ...body, userId: userId! }),
    });
    // (The list may not have loaded, and the page has to show this one.)
    queryClient.setQueryData<Highlight[]>(qk.highlights, (old) => old ?? []);
    await keep([saved]);
  };
  const draft = (selected: SelectedText, color: HighlightColor) => {
    // The same text again after a missing answer is the same highlight, not a second one.
    const again = sent.current?.from;
    return again?.version === null && sameText(again, selected)
      ? again
      : newHighlight(editionId, selected, color, newAnswerId(), Date.now());
  };
  /** Under another ID: the server remembers that this one was deleted. */
  const undo = async (h: HighlightDraft) => {
    try {
      const { color, note } = h;
      await save({ ...h, version: null }, { color: color ?? 'yellow', note: note ?? null });
    } catch (err) {
      say(failed('save', 'highlight', err), 'Try again', () => void undo(h));
    }
  };

  return {
    list,
    /** For the reader. */
    drawn,
    loadError: all.isLoadingError,
    canAdd: !!userId && !adding,
    edit: setEditing,
    /** Whether it was saved. */
    async add(selected: SelectedText, color: HighlightColor) {
      setAdding(true);
      try {
        await save(draft(selected, color), { color, note: null });
        return true;
      } catch (err) {
        say(failed('save', 'highlight', err));
        return false;
      } finally {
        setAdding(false);
      }
    },
    /** Nothing is kept until they save it. */
    addNote: (selected: SelectedText) => setEditing(draft(selected, 'yellow')),
    dialog: editing && (
      <HighlightDialog
        key={editing.id}
        highlight={editing}
        onClose={() => setEditing(null)}
        onSave={(look) => save(editing, look)}
        onDelete={async () => {
          await api.deleteHighlight(editing.id, userId!);
          await updateList<Highlight>(qk.highlights, (old) =>
            old.filter((h) => h.id !== editing.id),
          );
          const again = { ...editing, id: newAnswerId() };
          say('Highlight deleted.', 'Undo', () => void undo(again));
        }}
      />
    ),
  };
}

export type Highlights = ReturnType<typeof useHighlights>;

function Colors({
  value,
  disabled,
  onPick,
}: {
  /** The one it has now. None in the bar, where a colour does something right away. */
  value?: HighlightColor;
  disabled?: boolean;
  onPick: (color: HighlightColor) => void;
}) {
  return (
    <div
      className="flex"
      role={value ? 'radiogroup' : 'group'}
      aria-label={value ? 'Colour' : 'Highlight'}
    >
      {HIGHLIGHT_COLORS.map(({ color, name }) => (
        <button
          key={color}
          type="button"
          className="flex h-11 w-11 items-center justify-center rounded-full"
          aria-label={name}
          title={name}
          {...(value && { role: 'radio', 'aria-checked': value === color })}
          disabled={disabled}
          onClick={() => onPick(color)}
        >
          <span
            className="h-[26px] w-[26px] rounded-full"
            style={{
              background: highlightColors[color].dot,
              boxShadow: `inset 0 0 0 1px rgba(0,0,0,.16)${value === color ? ', 0 0 0 3px var(--dialog-bg), 0 0 0 5px var(--color-primary)' : ''}`,
            }}
          />
        </button>
      ))}
    </div>
  );
}

function HighlightDialog({
  highlight,
  onClose,
  onSave,
  onDelete,
}: {
  highlight: HighlightDraft;
  onClose: () => void;
  onSave: (look: HighlightLook) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [color, setColor] = useState<HighlightColor>(highlight.color ?? 'yellow');
  const [note, setNote] = useState(highlight.note ?? '');
  const isNew = highlight.version === null;
  return (
    <MarkDialog
      kind="highlight"
      title="Highlight"
      where={whereOf(highlight)}
      width={460}
      onClose={onClose}
      onSave={() => onSave({ color, note: note.trim() || null })}
      onDelete={isNew ? undefined : onDelete}
    >
      <Quote color={color} text={highlight.text} />
      <div className="-mx-2">
        <Colors value={color} onPick={setColor} />
      </div>
      <div className="field">
        <label htmlFor="highlight-note">Note</label>
        <textarea
          id="highlight-note"
          className="textarea"
          maxLength={20_000}
          // (On a touch screen that brings up the keyboard, over what they may only want to read.)
          data-autofocus={isNew || window.matchMedia('(pointer: fine)').matches || undefined}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
    </MarkDialog>
  );
}

function Quote({
  color,
  text,
  children,
}: {
  color: HighlightColor | null | undefined;
  text: string | null | undefined;
  children?: React.ReactNode;
}) {
  return (
    <span className="flex min-w-0 gap-3">
      <span
        className="my-[3px] w-1 flex-none rounded-[2px]"
        style={{ background: highlightColors[color ?? 'yellow'].dot }}
        aria-hidden
      />
      <span className="flex min-w-0 flex-col gap-1">
        <span className="line-clamp-3 font-reader text-[16px] leading-[23px] break-words">
          {text}
        </span>
        {children}
      </span>
    </span>
  );
}

/** In the reader's panel: a tap goes there, ⋯ opens it. */
export function HighlightList({
  marks,
  pal,
  onGo,
}: {
  marks: Highlights;
  pal: Pal;
  onGo: (h: Highlight) => void;
}) {
  if (!marks.list.length)
    return (
      <p className="px-5 text-caption" style={{ color: pal.muted }}>
        {marks.loadError ? 'Can’t load your highlights.' : 'No highlights.'}
      </p>
    );
  return (
    <ol className="flex flex-col">
      {marks.list.map((h) => (
        <li key={h.id} className="flex items-start pr-2">
          <button
            type="button"
            className="min-w-0 flex-1 py-[9px] pr-2 pl-5 text-left hover:bg-[color-mix(in_srgb,currentColor_6%,transparent)]"
            onClick={() => onGo(h)}
          >
            <Quote color={h.color} text={h.text}>
              {h.note && (
                <span className="text-[15px] leading-[21px] font-medium break-words whitespace-pre-wrap">
                  {h.note}
                </span>
              )}
              <span className="text-caption tabular" style={{ color: pal.muted }}>
                {whereOf(h)}
              </span>
            </Quote>
          </button>
          <button
            type="button"
            className="iconbtn flex-none"
            style={{ color: pal.ink }}
            aria-label={`Edit highlight: ${(h.text ?? '').slice(0, 60)}`}
            onClick={() => marks.edit(h)}
          >
            <Ellipsis size={20} />
          </button>
        </li>
      ))}
    </ol>
  );
}

type Selected = Pick<SelectionEvent, 'text' | 'at'> & { highlight?: SelectedText['highlight'] };

/** What is selected in a reader, and the bar for it. */
export function useSelection<S extends Selected>(
  highlights: Highlights,
  reader: RefObject<{ clearSelection(): void } | null>,
) {
  const [selection, setSelection] = useState<S | null>(null);
  /** The last thing that touched the text was a mouse: then the bar goes beside what they selected. */
  const mouse = useRef(window.matchMedia('(pointer: fine)').matches);
  /** The bar is being pressed. iOS takes the selection away as soon as something else is touched. */
  const pressing = useRef(false);
  const gone = useRef(false);
  const clear = () => {
    pressing.current = false;
    reader.current?.clearSelection();
    setSelection(null);
  };
  /** Let go of the bar, perhaps without pressing anything. */
  const released = () => {
    if (!pressing.current) return;
    pressing.current = false;
    if (gone.current) setSelection(null);
  };
  const selected = selection?.highlight && { text: selection.text, highlight: selection.highlight };
  return {
    clear,
    onSelect: (e: S | null) => {
      gone.current = !e;
      if (e || !pressing.current) setSelection(e);
    },
    /** For every pointer that goes down on the text. */
    onPointer: (e: { pointerType: string }) => void (mouse.current = e.pointerType === 'mouse'),
    /** How much higher messages go, so that they aren't over the bar. */
    raise: selection && !mouse.current ? 80 : 0,
    /** `onListen`: only with an audiobook to read along with. */
    bar: (pal: Pal, height: number, onListen?: (selection: S) => void) =>
      selection &&
      (selected || onListen) &&
      (selection.at || !mouse.current) && (
        <SelectionBar
          at={selection.at}
          mouse={mouse.current}
          height={height}
          pal={pal}
          disabled={!highlights.canAdd}
          onColor={
            selected &&
            ((color) => void highlights.add(selected, color).then((saved) => saved && clear()))
          }
          onNote={() => {
            if (selected) highlights.addNote(selected);
            clear();
          }}
          onListen={
            onListen &&
            (() => {
              clear();
              onListen(selection);
            })
          }
          // Pressing it mustn't take the selection away first.
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={(e) => {
            e.preventDefault();
            // (A mouse can let go somewhere else, and we would never hear of it.)
            pressing.current = isIOS && e.pointerType !== 'mouse';
          }}
          onPointerUp={() => window.setTimeout(released, 400)}
          onPointerCancel={released}
        />
      ),
  };
}

/** Beside the selected text for a mouse; on a touch screen at the foot, or at the top when the text is there. */
function SelectionBar({
  at,
  mouse,
  height,
  pal,
  disabled,
  onColor,
  onNote,
  onListen,
  ...press
}: {
  at: SelectionEvent['at'];
  mouse: boolean;
  /** Of the page it is on */
  height: number;
  pal: Pal;
  disabled: boolean;
  /** Not in books whose pages can't have highlights yet */
  onColor?: (color: HighlightColor) => void;
  onNote: () => void;
  /** Only with an audiobook to read along with */
  onListen?: () => void;
} & Pick<
  React.DOMAttributes<HTMLElement>,
  'onMouseDown' | 'onPointerDown' | 'onPointerUp' | 'onPointerCancel'
>) {
  const [HIGH, GAP] = [56, 10];
  let top: number | undefined;
  if (mouse && at) {
    const under = at.bottom * height + GAP;
    const over = at.top * height - GAP - HIGH;
    top = under + HIGH <= height ? under : Math.max(8, over);
  } else if (at && at.bottom * height > height - HIGH - 24 && at.top * height > HIGH + 24) top = 16;
  return (
    <div
      className={`pointer-events-none absolute inset-x-2 z-10 flex ${mouse ? '' : 'justify-center'}`}
      style={top === undefined ? { bottom: 16 } : { top }}
    >
      {mouse && at && <span style={{ flex: `0 1 calc(${at.right * 100}% + 2px)` }} />}
      <div
        className="pointer-events-auto flex h-14 flex-none items-center rounded-full px-1.5 shadow-[0_6px_22px_rgba(0,0,0,.22)]"
        style={{ background: pal.surface, border: `1px solid ${pal.border}`, color: pal.ink }}
        role="toolbar"
        aria-label="Selected text"
        data-testid="selection-bar"
        {...press}
      >
        {onColor && (
          <>
            <Colors disabled={disabled} onPick={onColor} />
            <span className="mx-1 h-7 w-px" style={{ background: pal.border }} />
            <button
              type="button"
              className="flex h-11 items-center gap-[7px] rounded-full px-[11px] text-[15px] font-medium hover:bg-[color-mix(in_srgb,currentColor_6%,transparent)]"
              disabled={disabled}
              onClick={onNote}
            >
              <StickyNote size={20} strokeWidth={1.75}>
                <path d="M7 9h9M7 14h4" />
              </StickyNote>
              Note
            </button>
          </>
        )}
        {onListen && (
          <button
            type="button"
            className="iconbtn !h-11 !w-11"
            style={{ color: pal.ink }}
            aria-label="Listen from here"
            title="Listen from here"
            onClick={onListen}
            data-testid="listen-from-here"
          >
            <Headphones size={22} strokeWidth={1.75} />
          </button>
        )}
      </div>
    </div>
  );
}
