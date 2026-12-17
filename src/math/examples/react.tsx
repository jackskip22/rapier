// SPDX-License-Identifier: MIT
import {useEffect, useMemo, useRef} from 'react';
import {render, observe} from 'rapier-math';

export function Equation({source, displayMode = false}: {source: string; displayMode?: boolean}) {
  const ref = useRef<HTMLSpanElement>(null);
  const result = useMemo(() => {
    try { return render(source, {displayMode}); }
    catch { return null; }
  }, [source, displayMode]);
  const svg = result && result.errors.length === 0 ? result.svg : null;
  useEffect(() => {
    if (ref.current && svg) return observe(ref.current);
  }, [svg]);
  if (!svg) return <code>{source}</code>;
  return <span ref={ref} dangerouslySetInnerHTML={{__html: svg}} />;
}
