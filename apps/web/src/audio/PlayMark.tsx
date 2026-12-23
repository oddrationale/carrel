import { PauseGlyph, PlayGlyph } from '../components/icons';
import { Spinner } from '../components/ui';
import { usePlayButton } from './engine';

/** The mark on a play button: play, pause, or a spinner while the audiobook loads. */
export function PlayMark({ size }: { size: number }) {
  const { on, loading } = usePlayButton();
  if (loading)
    return (
      <span className="inline-flex" style={{ fontSize: size }}>
        <Spinner className="!h-[0.9em] !w-[0.9em]" label="" />
      </span>
    );
  return on ? <PauseGlyph size={size} /> : <PlayGlyph size={size} />;
}
