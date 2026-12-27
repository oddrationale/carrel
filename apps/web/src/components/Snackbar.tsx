import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

interface Snack {
  id: number;
  text: string;
  action?: string;
  onAction?: () => void;
}

type Say = (text: string, action?: string, onAction?: () => void) => void;

const Ctx = createContext<{ say: Say; dialogOpen: (open: boolean) => void }>({
  say: () => {},
  dialogOpen: () => {},
});

export const useSnack = () => useContext(Ctx).say;
export const useSnackDialogGate = () => useContext(Ctx).dialogOpen;

/**
 * Snackbars per the wiki's Design-decisions page: M3 inverse surface; 4 s, or 10 s with an action, paused while hovered or
 * focused; never drawn over a dialog (held back until it closes).
 */
export function SnackbarProvider({ children }: { children: ReactNode }) {
  const [snack, setSnack] = useState<Snack | null>(null);
  const [dialogs, setDialogs] = useState(0);
  const timer = useRef<number | undefined>(undefined);
  const held = useRef(false);
  const idRef = useRef(0);

  const arm = useCallback((s: Snack | null) => {
    window.clearTimeout(timer.current);
    if (!s || held.current) return;
    timer.current = window.setTimeout(
      () => setSnack((cur) => (cur?.id === s.id ? null : cur)),
      s.action ? 10_000 : 4_000,
    );
  }, []);

  const say = useCallback<Say>(
    (text, action, onAction) => {
      const s = { id: ++idRef.current, text, action, onAction };
      setSnack(s);
      arm(s);
    },
    [arm],
  );

  const dialogOpen = useCallback(
    (open: boolean) => setDialogs((n) => Math.max(0, n + (open ? 1 : -1))),
    [],
  );

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const hold = () => {
    held.current = true;
    window.clearTimeout(timer.current);
  };
  const release = () => {
    held.current = false;
    arm(snack);
  };

  return (
    <Ctx.Provider value={{ say, dialogOpen }}>
      {children}
      <div
        className="pointer-events-none fixed right-[calc(var(--ask-w,0px)+var(--safe-right))] left-[var(--safe-left)] z-[60] flex justify-center px-4"
        style={{ bottom: 'var(--snack-bottom, calc(24px + var(--safe-bottom)))' }}
        role="status"
        aria-live="polite"
      >
        {snack && dialogs === 0 && (
          <div
            className="snack"
            key={snack.id}
            onMouseEnter={hold}
            onMouseLeave={release}
            onFocus={hold}
            onBlur={release}
          >
            <span>{snack.text}</span>
            {snack.action && (
              <button
                type="button"
                onClick={() => {
                  const fn = snack.onAction;
                  setSnack(null);
                  held.current = false;
                  fn?.();
                }}
              >
                {snack.action}
              </button>
            )}
          </div>
        )}
      </div>
    </Ctx.Provider>
  );
}
