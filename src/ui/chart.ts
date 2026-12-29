export interface ChartPoint {
  t: number;
  v: number;
}

export function renderLineChart(
  points: ChartPoint[],
  unit = '',
  precision?: number,
): SVGSVGElement {
  const w = 360;
  const h = 110;
  const padL = 42;
  const padR = 10;
  const padT = 10;
  const padB = 20;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('class', 'spark-chart');

  const fmt = (n: number) =>
    precision !== undefined ? n.toFixed(precision) : Number.isInteger(n) ? String(n) : n.toFixed(1);

  if (points.length === 0) {
    const text = document.createElementNS(ns, 'text');
    text.setAttribute('x', String(w / 2));
    text.setAttribute('y', String(h / 2));
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('fill', '#6b7280');
    text.setAttribute('font-size', '11');
    text.textContent = 'Waiting for data…';
    svg.appendChild(text);
    return svg;
  }

  let minV = Math.min(...points.map((p) => p.v));
  let maxV = Math.max(...points.map((p) => p.v));
  if (minV === maxV) {
    minV -= 1;
    maxV += 1;
  } else {
    const margin = (maxV - minV) * 0.1;
    minV -= margin;
    maxV += margin;
  }

  const minT = points[0].t;
  const maxT = points.length > 1 ? points[points.length - 1].t : minT + 1000;
  const spanT = Math.max(1, maxT - minT);

  const xOf = (t: number) => padL + ((t - minT) / spanT) * plotW;
  const yOf = (v: number) => padT + (1 - (v - minV) / (maxV - minV)) * plotH;

  // Gridlines + Y labels
  for (const frac of [0, 0.5, 1]) {
    const y = padT + frac * plotH;
    const val = maxV - frac * (maxV - minV);
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', String(padL));
    line.setAttribute('x2', String(w - padR));
    line.setAttribute('y1', y.toFixed(1));
    line.setAttribute('y2', y.toFixed(1));
    line.setAttribute('stroke', '#272c38');
    line.setAttribute('stroke-width', '1');
    svg.appendChild(line);

    const lbl = document.createElementNS(ns, 'text');
    lbl.setAttribute('x', String(padL - 5));
    lbl.setAttribute('y', (y + 3).toFixed(1));
    lbl.setAttribute('text-anchor', 'end');
    lbl.setAttribute('fill', '#8b94a7');
    lbl.setAttribute('font-size', '9.5');
    lbl.textContent = fmt(val);
    svg.appendChild(lbl);
  }

  // X timestamps
  const startLbl = document.createElementNS(ns, 'text');
  startLbl.setAttribute('x', String(padL));
  startLbl.setAttribute('y', String(h - 4));
  startLbl.setAttribute('fill', '#8b94a7');
  startLbl.setAttribute('font-size', '9.5');
  startLbl.textContent = new Date(minT).toTimeString().slice(0, 5);
  svg.appendChild(startLbl);

  const endLbl = document.createElementNS(ns, 'text');
  endLbl.setAttribute('x', String(w - padR));
  endLbl.setAttribute('y', String(h - 4));
  endLbl.setAttribute('text-anchor', 'end');
  endLbl.setAttribute('fill', '#8b94a7');
  endLbl.setAttribute('font-size', '9.5');
  endLbl.textContent = new Date(maxT).toTimeString().slice(0, 5);
  svg.appendChild(endLbl);

  if (points.length === 1) {
    const cx = xOf(points[0].t);
    const cy = yOf(points[0].v);
    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', cx.toFixed(1));
    dot.setAttribute('cy', cy.toFixed(1));
    dot.setAttribute('r', '4');
    dot.setAttribute('fill', '#4c8dff');
    svg.appendChild(dot);
  } else {
    const d = points
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.t).toFixed(1)},${yOf(p.v).toFixed(1)}`)
      .join(' ');
    const areaD = `${d} L${xOf(points[points.length - 1].t).toFixed(1)},${(padT + plotH).toFixed(1)} L${xOf(points[0].t).toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

    const area = document.createElementNS(ns, 'path');
    area.setAttribute('d', areaD);
    area.setAttribute('fill', 'rgba(76, 141, 255, 0.12)');
    svg.appendChild(area);

    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', '#4c8dff');
    path.setAttribute('stroke-width', '2');
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('stroke-linecap', 'round');
    svg.appendChild(path);

    const last = points[points.length - 1];
    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', xOf(last.t).toFixed(1));
    dot.setAttribute('cy', yOf(last.v).toFixed(1));
    dot.setAttribute('r', '3');
    dot.setAttribute('fill', '#60a5fa');
    svg.appendChild(dot);
  }

  svg.setAttribute('aria-label', `Chart (${points.length} samples${unit ? `, ${unit}` : ''})`);
  return svg;
}
