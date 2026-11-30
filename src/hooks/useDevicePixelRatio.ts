import { useEffect, useState } from 'react';

/** Current devicePixelRatio; updates when the window moves to another monitor or OS scaling changes. */
export function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);

  useEffect(() => {
    let query: MediaQueryList | null = null;
    const onChange = () => {
      setDpr(window.devicePixelRatio || 1);
      watch();
    };
    // A resolution query only fires when leaving that exact DPR, so re-arm after each change.
    const watch = () => {
      query?.removeEventListener('change', onChange);
      query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      query.addEventListener('change', onChange);
    };
    watch();
    return () => query?.removeEventListener('change', onChange);
  }, []);

  return dpr;
}
