import { describe, expect, it } from 'vite-plus/test';
import { detectIOS } from '../src/lib/ios';

const nav = (userAgent: string, maxTouchPoints = 0) => ({ userAgent, maxTouchPoints });

describe('detectIOS', () => {
  it('knows iPhones and iPads, also an iPad that says it is a Mac', () => {
    expect(detectIOS(nav('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)', 5))).toBe(true);
    expect(detectIOS(nav('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5))).toBe(true);
  });
  it('leaves everything else alone', () => {
    expect(detectIOS(nav('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'))).toBe(false);
    expect(detectIOS(nav('Mozilla/5.0 (Linux; Android 16) Chrome/140.0.0.0 Mobile', 5))).toBe(
      false,
    );
    expect(detectIOS(nav('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 10))).toBe(false);
  });
});
