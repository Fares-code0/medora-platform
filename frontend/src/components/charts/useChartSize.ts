import { useEffect, useRef, useState } from 'react';

import { CHART_HEIGHT, CHART_WIDTH } from './chart-utils';

/**
 * The frame of a wide SVG chart: as wide as its card, with a height that
 * follows the width between a floor and a ceiling. Anything that stands in for
 * the chart (a skeleton) takes the same classes, so nothing moves on load.
 */
export const CHART_FRAME_CLASS = 'aspect-[640/260] max-h-[300px] min-h-[190px] w-full';

/**
 * The frame's real size, so the chart is drawn at 1:1.
 *
 * A fixed 640-unit viewBox stretched to the card scaled the text with it: the
 * 10px axis labels came out near 17px on a laptop and near 4px on a phone.
 * Drawn at the measured size they are 10px everywhere. The fixed size is the
 * first frame's, and the answer wherever nothing can be measured.
 */
export function useChartSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: CHART_WIDTH, height: CHART_HEIGHT });

  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const width = Math.round(node.clientWidth);
      const height = Math.round(node.clientHeight);
      if (width === 0 || height === 0) return;
      setSize((now) => (now.width === width && now.height === height ? now : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return { ref, ...size };
}
