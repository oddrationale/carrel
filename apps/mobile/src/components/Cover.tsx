import { coverInk } from '@carrel/ui-tokens';
import { Image } from 'expo-image';
import { useState } from 'react';
import { Text as RNText, View } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';

import { FONT_FAMILY } from './Text';

const SERIF = 'serif';

export interface CoverProps {
  title: string;
  author?: string;
  /** Placeholder colour from the server (BookSummary.coverColor). */
  color?: string;
  /** Ink colour for the placeholder (BookSummary.coverInk); derived from `color` when absent. */
  ink?: string;
  /** Cover image; falls back to the typographic placeholder on error. */
  source?: { uri: string; headers?: Record<string, string> } | null;
  /** The image couldn't be shown. */
  onFail?: () => void;
  /** Width over height of the cover (BookSummary.coverAspect); read from the image when absent. */
  aspect?: number;
  /** Width of the 2:3 slot the cover sits in; a narrow cover may be drawn narrower. */
  width: number;
  /**
   * Where a cover that isn't 2:3 (most audiobook covers are square) sits in its slot. `hug` drops the
   * slot: the component is as big as the cover.
   */
  fit?: 'bottom' | 'center' | 'hug';
  /** thumb: initial only (32–80dp rows); shelf: title + rule; full: title + rule + author. */
  variant?: 'thumb' | 'shelf' | 'full';
}

const BOOK = 2 / 3;

/** The size a cover is drawn at in a 2:3 slot `width` wide. Close to 2:3 counts as 2:3, so rows line up. */
export function coverSize(width: number, aspect: number | undefined) {
  const height = Math.round(width / BOOK);
  if (!aspect || Math.abs(aspect / BOOK - 1) < 0.05) return { width, height };
  const w = Math.min(width, Math.round(height * aspect));
  return { width: w, height: Math.round(w / aspect) };
}

/**
 * Book cover in its own shape, never cropped, with the prototype's typographic placeholder (2:3) when
 * there's no image.
 */
export function Cover({
  title,
  author,
  color = '#1f3a4d',
  ink: inkProp,
  source,
  onFail,
  aspect,
  width: slot,
  fit = 'bottom',
  variant = 'shelf',
}: CoverProps) {
  const { scheme } = useTheme();
  /** (Another one may do, and also the same after it was away: then it was fetched again.) */
  const [failed, setFailed] = useState<string>();
  if (failed && !source) setFailed(undefined);
  const [natural, setNatural] = useState<number>();
  const showImage = !!source?.uri && source.uri !== failed;
  const { width, height } = coverSize(slot, showImage ? (aspect ?? natural) : undefined);
  const k = width / 200; // placeholder art is drawn on a 200×300 grid
  const ink = inkProp ?? coverInk(color);
  const light = luminance(color) > 0.7;

  const art = (
    <View
      style={{
        width,
        height,
        borderRadius: 4,
        overflow: 'hidden',
        backgroundColor: color,
        boxShadow:
          scheme === 'dark'
            ? '0 1px 2px rgba(0,0,0,0.5)'
            : '0 1px 2px rgba(0,0,0,0.10), 0 4px 12px rgba(0,0,0,0.08)',
      }}
      accessibilityRole="image"
      accessibilityLabel={`Cover of ${title}`}
    >
      {showImage ? (
        <Image
          source={source}
          style={{ width, height }}
          contentFit="cover"
          onError={() => {
            setFailed(source.uri);
            onFail?.();
          }}
          onLoad={(e) => {
            if (!aspect && e.source.height) setNatural(e.source.width / e.source.height);
          }}
          transition={120}
        />
      ) : variant === 'thumb' ? (
        <View style={{ flex: 1, alignItems: 'center' }}>
          <RNText
            style={{
              position: 'absolute',
              top: 64 * k,
              fontFamily: SERIF,
              fontWeight: '700',
              fontSize: 150 * k,
              lineHeight: 160 * k,
              color: ink,
              includeFontPadding: false,
            }}
          >
            {title.replace(/^The /, '').charAt(0).toUpperCase()}
          </RNText>
          <View
            style={{
              position: 'absolute',
              top: 248 * k,
              width: 48 * k,
              height: Math.max(1, 5 * k),
              backgroundColor: ink,
              opacity: 0.8,
            }}
          />
        </View>
      ) : (
        <View style={{ flex: 1, paddingHorizontal: 18 * k, paddingTop: 28 * k }}>
          <RNText
            numberOfLines={5}
            style={{
              fontFamily: SERIF,
              fontWeight: '700',
              fontSize: 21 * k,
              lineHeight: 25 * k,
              color: ink,
              includeFontPadding: false,
            }}
          >
            {title}
          </RNText>
          {variant === 'full' && author ? (
            <View style={{ position: 'absolute', left: 18 * k, right: 18 * k, top: 248 * k }}>
              <View style={{ width: 32 * k, height: Math.max(1, 2 * k), backgroundColor: ink }} />
              <RNText
                numberOfLines={1}
                style={{
                  marginTop: 12 * k,
                  fontFamily: FONT_FAMILY,
                  fontSize: 13 * k,
                  color: ink,
                  opacity: 0.85,
                }}
              >
                {author}
              </RNText>
            </View>
          ) : (
            <View
              style={{
                position: 'absolute',
                left: 18 * k,
                top: 262 * k,
                width: 36 * k,
                height: Math.max(1, 3 * k),
                backgroundColor: ink,
              }}
            />
          )}
        </View>
      )}
      {/* Dark mode dims covers (80%, light ones 88%) and the 1px inner edge. */}
      {scheme === 'dark' ? (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            inset: 0,
            backgroundColor: '#000',
            opacity: light ? 0.12 : 0.2,
          }}
        />
      ) : null}
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          inset: 0,
          borderRadius: 4,
          borderWidth: 1,
          borderColor: scheme === 'dark' ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.08)',
        }}
      />
    </View>
  );
  if (fit === 'hug') return art;
  return (
    <View
      style={{
        width: slot,
        height: Math.round(slot / BOOK),
        alignItems: 'center',
        justifyContent: fit === 'center' ? 'center' : 'flex-end',
      }}
    >
      {art}
    </View>
  );
}

function luminance(hex: string): number {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16);
  if (Number.isNaN(n)) return 0;
  return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}
