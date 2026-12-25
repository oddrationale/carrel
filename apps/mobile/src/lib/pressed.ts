/**
 * What a press does is settled when the finger comes down. While it is down, what is under it can become something
 * else, and Android takes the lifting for a press on that. `key` names the thing that is pressed.
 */
export function createPresses() {
  const held = new Map<string, () => void>();
  return (key: string, act: () => void) => ({
    onPressIn: () => void held.set(key, act),
    // (A screen reader presses without a finger.)
    onPress: () => {
      const meant = held.get(key) ?? act;
      held.delete(key);
      meant();
    },
  });
}
