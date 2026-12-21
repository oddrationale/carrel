import { describe, expect, it } from 'vite-plus/test';
import { adbText, center, findNode, parseUiDump, screenTexts } from '../src/emulator-ui.js';

const xml = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" content-desc="" bounds="[0,0][1080,2400]">
<node index="0" text="Library" class="android.widget.TextView" content-desc="" bounds="[40,100][300,180]" />
<node index="1" text="" class="android.view.View" content-desc="Open settings" bounds="[900,100][1040,180]" />
<node index="2" text="Moby-Dick &amp; other tales" class="android.widget.TextView" content-desc="" bounds="[40,300][1040,380]" />
<node index="3" text="Play" class="android.widget.Button" content-desc="" bounds="[40,500][200,580]" />
<node index="4" text="Play" class="android.widget.Button" content-desc="" bounds="[40,700][200,780]" />
</node></hierarchy>`;

describe('emulator UI helper', () => {
  const nodes = parseUiDump(xml);

  it('parses nodes, bounds and entities', () => {
    expect(nodes).toHaveLength(6);
    expect(nodes[3]).toEqual({
      text: 'Moby-Dick & other tales',
      desc: '',
      bounds: [40, 300, 1040, 380],
    });
    expect(screenTexts(nodes)).toEqual([
      'Library',
      'Open settings',
      'Moby-Dick & other tales',
      'Play',
      'Play',
    ]);
  });

  it('finds by text or label, first or last', () => {
    expect(center(findNode(nodes, 'Library')!)).toEqual([170, 140]);
    expect(center(findNode(nodes, 'Open settings')!)).toEqual([970, 140]);
    expect(findNode(nodes, 'Play')!.bounds[1]).toBe(500);
    expect(findNode(nodes, 'Play', true)!.bounds[1]).toBe(700);
  });

  it('matches long targets as part of the text, short ones exactly', () => {
    expect(findNode(nodes, 'Moby-Dick &')?.text).toBe('Moby-Dick & other tales');
    expect(findNode(nodes, 'Lib')).toBeUndefined();
  });

  it('escapes text for adb input', () => {
    expect(adbText("Tom's book (2)")).toBe("Tom\\'s%sbook%s\\(2\\)");
  });
});
