import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

let reduced = false;
AccessibilityInfo.isReduceMotionEnabled()
  .then((on) => {
    reduced = on;
  })
  .catch(() => {});

/** Whether the phone is set to remove animations. */
export function useReducedMotion() {
  const [on, setOn] = useState(reduced);
  useEffect(() => {
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => {
      reduced = v;
      setOn(v);
    });
    return () => sub.remove();
  }, []);
  return on;
}
