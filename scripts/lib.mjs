export function parseCSV(text) {
  const s = text.replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '"') {
      if (quoted && s[i + 1] === '"') {
        field += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (ch === "," && !quoted) {
      row.push(field);
      field = "";
    } else if ((ch === "\n" || ch === "\r") && !quoted) {
      if (ch === "\r" && s[i + 1] === "\n") i += 1;
      row.push(field);
      if (row.some((v) => v !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length) {
    row.push(field);
    if (row.some((v) => v !== "")) rows.push(row);
  }
  const header = rows.shift();
  return rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

function csvCell(value) {
  if (value === null || value === undefined) return "";
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCSV(rows, columns) {
  const cols = columns || (rows[0] ? Object.keys(rows[0]) : []);
  return [
    cols.map(csvCell).join(","),
    ...rows.map((row) => cols.map((col) => csvCell(row[col])).join(",")),
  ].join("\n") + "\n";
}

export function numberOrNull(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (!s || s.toUpperCase() === "NA") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function round(value, digits = 4) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const f = 10 ** digits;
  return Math.round((value + Number.EPSILON) * f) / f;
}

export const sum = (xs) => xs.reduce((a, b) => a + b, 0);
export const mean = (xs) => (xs.length ? sum(xs) / xs.length : null);

export function variance(xs, ddof = 1) {
  if (xs.length <= ddof) return null;
  const m = mean(xs);
  return sum(xs.map((x) => (x - m) ** 2)) / (xs.length - ddof);
}

export function sd(xs, ddof = 1) {
  const v = variance(xs, ddof);
  return v === null ? null : Math.sqrt(v);
}

export function quantile(xs, q) {
  if (!xs.length) return null;
  const a = [...xs].sort((x, y) => x - y);
  const pos = (a.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return a[lo] + (a[hi] - a[lo]) * (pos - lo);
}

export function uniqueSorted(xs) {
  return [...new Set(xs)].sort((a, b) => String(a).localeCompare(String(b)));
}

export function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}

export function logGamma(z) {
  const cof = [
    76.18009172947146, -86.50532032941677, 24.01409824083091,
    -1.231739572450155, 0.001208650973866179, -0.000005395239384953,
  ];
  let y = z;
  let tmp = z + 5.5;
  tmp -= (z + 0.5) * Math.log(tmp);
  let ser = 1.000000190735;
  for (const c of cof) {
    y += 1;
    ser += c / y;
  }
  return -tmp + Math.log((2.5066282746310005 * ser) / z);
}

function betaContinuedFraction(a, b, x) {
  const MAXIT = 300;
  const EPS = 3e-14;
  const FPMIN = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = -((a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < EPS) break;
  }
  return h;
}

export function regularizedIncompleteBeta(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) +
      a * Math.log(x) + b * Math.log(1 - x),
  );
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betaContinuedFraction(a, b, x)) / a;
  }
  return 1 - (bt * betaContinuedFraction(b, a, 1 - x)) / b;
}

export function tTwoSidedP(t, df) {
  if (!Number.isFinite(t) || !Number.isFinite(df) || df <= 0) return null;
  return clamp(regularizedIncompleteBeta(df / (df + t * t), df / 2, 0.5), 0, 1);
}

function gammaSeriesP(a, x) {
  const EPS = 3e-14;
  let ap = a;
  let term = 1 / a;
  let del = term;
  let sumValue = term;
  for (let n = 1; n <= 500; n += 1) {
    ap += 1;
    del *= x / ap;
    sumValue += del;
    if (Math.abs(del) < Math.abs(sumValue) * EPS) break;
  }
  return sumValue * Math.exp(-x + a * Math.log(x) - logGamma(a));
}

function gammaContinuedFractionQ(a, x) {
  const EPS = 3e-14;
  const FPMIN = 1e-300;
  let b = x + 1 - a;
  let c = 1 / FPMIN;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= 500; i += 1) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = b + an / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
}

export function gammaQ(a, x) {
  if (x <= 0) return 1;
  return x < a + 1 ? 1 - gammaSeriesP(a, x) : gammaContinuedFractionQ(a, x);
}

export function chiSquareUpperP(x, df) {
  if (!Number.isFinite(x) || x <= 0) return 1;
  return clamp(gammaQ(df / 2, x / 2), 0, 1);
}

export function tCritical95(df) {
  let lo = 0;
  let hi = 200;
  for (let i = 0; i < 90; i += 1) {
    const mid = (lo + hi) / 2;
    if (tTwoSidedP(mid, df) > 0.05) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export function fUpperP(f, df1, df2) {
  if (!Number.isFinite(f) || f <= 0) return 1;
  const x = (df1 * f) / (df1 * f + df2);
  return clamp(1 - regularizedIncompleteBeta(x, df1 / 2, df2 / 2), 0, 1);
}

export function holmAdjust(items) {
  const order = items
    .map((item, idx) => ({ idx, p: item.p }))
    .sort((a, b) => a.p - b.p);
  const result = new Array(items.length);
  let running = 0;
  order.forEach((entry, rank) => {
    running = Math.min(1, Math.max(running, entry.p * (items.length - rank)));
    result[entry.idx] = running;
  });
  return result;
}

export function ranks(xs) {
  const sorted = xs
    .map((value, index) => ({ value, index }))
    .sort((a, b) => a.value - b.value);
  const result = new Array(xs.length);
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1].value === sorted[i].value) j += 1;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) result[sorted[k].index] = rank;
    i = j + 1;
  }
  return result;
}

export function pearson(xs, ys) {
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < xs.length; i += 1) {
    const a = xs[i] - mx;
    const b = ys[i] - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  return num / Math.sqrt(dx * dy);
}

export function correlationTest(xs, ys, method = "spearman") {
  const n = xs.length;
  if (n < 3) return { n, estimate: null, t: null, p: null };
  const x = method === "spearman" ? ranks(xs) : xs;
  const y = method === "spearman" ? ranks(ys) : ys;
  const r = pearson(x, y);
  const safe = clamp(r, -0.999999999999, 0.999999999999);
  const t = safe * Math.sqrt((n - 2) / (1 - safe * safe));
  return { n, estimate: r, t, p: tTwoSidedP(t, n - 2) };
}

export function welchTest(a, b, labelA = "A", labelB = "B") {
  const na = a.length;
  const nb = b.length;
  const ma = mean(a);
  const mb = mean(b);
  const va = variance(a, 1);
  const vb = variance(b, 1);
  const diff = ma - mb;
  const se2 = va / na + vb / nb;
  const t = diff / Math.sqrt(se2);
  const df = se2 ** 2 / ((va / na) ** 2 / (na - 1) + (vb / nb) ** 2 / (nb - 1));
  const crit = tCritical95(df);
  return {
    group_a: labelA,
    group_b: labelB,
    n_a: na,
    n_b: nb,
    mean_a: ma,
    mean_b: mb,
    mean_diff: diff,
    ci95_low: diff - crit * Math.sqrt(se2),
    ci95_high: diff + crit * Math.sqrt(se2),
    t,
    df,
    p: tTwoSidedP(t, df),
  };
}

export function pairedTTest(a, b, label = "A-B") {
  const diffs = a.map((x, i) => x - b[i]);
  const n = diffs.length;
  const m = mean(diffs);
  const s = sd(diffs);
  const se = s / Math.sqrt(n);
  const t = m / se;
  const df = n - 1;
  const crit = tCritical95(df);
  return {
    label,
    n,
    mean_diff: m,
    sd_diff: s,
    se_diff: se,
    ci95_low: m - crit * se,
    ci95_high: m + crit * se,
    t,
    df,
    p: tTwoSidedP(t, df),
    hedges_g: (m / s) * (1 - 3 / (4 * df - 1)),
  };
}

export function kruskalWallis(groups, adjustEta = true) {
  const all = groups.flatMap((g) => g.values);
  const n = all.length;
  const r = ranks(all);
  const rankMap = [];
  let offset = 0;
  const summaries = groups.map((g) => {
    const rr = r.slice(offset, offset + g.values.length);
    offset += g.values.length;
    const meanRank = mean(rr);
    rankMap.push(...rr);
    return {
      label: g.label,
      n: g.values.length,
      mean: mean(g.values),
      sd: sd(g.values),
      median: quantile(g.values, 0.5),
      mean_rank: meanRank,
    };
  });
  const h0 = (12 / (n * (n + 1))) * sum(summaries.map((g) => g.n * g.mean_rank ** 2)) - 3 * (n + 1);
  const counts = new Map();
  all.forEach((value) => counts.set(value, (counts.get(value) || 0) + 1));
  const tieTerm = sum([...counts.values()].filter((c) => c > 1).map((c) => c ** 3 - c));
  const correction = n > 1 ? 1 - tieTerm / (n ** 3 - n) : 1;
  const h = h0 / correction;
  const k = groups.length;
  return {
    n,
    k,
    statistic: h,
    df: k - 1,
    p: chiSquareUpperP(h, k - 1),
    eta_squared_h: adjustEta ? Math.max(0, (h - k + 1) / (n - k)) : h / (n - 1),
    tie_correction: correction,
    groups: summaries,
  };
}

export function friedmanTest(rows) {
  const n = rows.length;
  const k = rows[0].length;
  const ranksByRow = rows.map((row) => ranks(row));
  const rankSums = new Array(k).fill(0);
  ranksByRow.forEach((row) => row.forEach((r, j) => { rankSums[j] += r; }));
  const q0 = (12 / (n * k * (k + 1))) * sum(rankSums.map((r) => r * r)) - 3 * n * (k + 1);
  let tieSum = 0;
  ranksByRow.forEach((row) => {
    const counts = new Map();
    row.forEach((r) => counts.set(r, (counts.get(r) || 0) + 1));
    counts.forEach((c) => { if (c > 1) tieSum += c ** 3 - c; });
  });
  const correction = 1 - tieSum / (n * (k ** 3 - k));
  const q = q0 / correction;
  return {
    n,
    k,
    statistic: q,
    df: k - 1,
    p: chiSquareUpperP(q, k - 1),
    kendall_w: q / (n * (k - 1)),
    mean_rank: rankSums.map((r) => r / n),
    tie_correction: correction,
  };
}

export function solveLinearSystem(matrix, vector) {
  const n = matrix.length;
  const a = matrix.map((row, i) => [...row, vector[i]]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    }
    if (Math.abs(a[pivot][col]) < 1e-12) throw new Error("奇异矩阵：无法求解回归");
    [a[col], a[pivot]] = [a[pivot], a[col]];
    const div = a[col][col];
    for (let j = col; j <= n; j += 1) a[col][j] /= div;
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const factor = a[row][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j += 1) a[row][j] -= factor * a[col][j];
    }
  }
  return a.map((row) => row[n]);
}

export function invertMatrix(matrix) {
  const n = matrix.length;
  const aug = matrix.map((row, i) => [
    ...row,
    ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  ]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(aug[row][col]) > Math.abs(aug[pivot][col])) pivot = row;
    }
    if (Math.abs(aug[pivot][col]) < 1e-12) throw new Error("奇异矩阵：无法求逆");
    [aug[col], aug[pivot]] = [aug[pivot], aug[col]];
    const div = aug[col][col];
    for (let j = 0; j < 2 * n; j += 1) aug[col][j] /= div;
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const factor = aug[row][col];
      if (factor === 0) continue;
      for (let j = 0; j < 2 * n; j += 1) aug[row][j] -= factor * aug[col][j];
    }
  }
  return aug.map((row) => row.slice(n));
}

export function ols(rows, yKey, predictorKeys) {
  const clean = rows.filter((row) =>
    Number.isFinite(row[yKey]) && predictorKeys.every((key) => Number.isFinite(row[key])),
  );
  const n = clean.length;
  const p = predictorKeys.length + 1;
  const x = clean.map((row) => [1, ...predictorKeys.map((key) => row[key])]);
  const y = clean.map((row) => row[yKey]);
  const xtx = Array.from({ length: p }, (_, i) =>
    Array.from({ length: p }, (_, j) => sum(x.map((row) => row[i] * row[j]))),
  );
  const xty = Array.from({ length: p }, (_, i) => sum(x.map((row, k) => row[i] * y[k])));
  const beta = solveLinearSystem(xtx, xty);
  const fitted = x.map((row) => sum(row.map((v, i) => v * beta[i])));
  const residual = y.map((v, i) => v - fitted[i]);
  const sse = sum(residual.map((r) => r * r));
  const yMean = mean(y);
  const sst = sum(y.map((v) => (v - yMean) ** 2));
  const df = n - p;
  const mse = sse / df;
  const inv = invertMatrix(xtx);
  const names = ["(Intercept)", ...predictorKeys];
  const coefficients = names.map((name, i) => {
    const se = Math.sqrt(mse * inv[i][i]);
    const t = beta[i] / se;
    const crit = tCritical95(df);
    return {
      term: name,
      beta_log: beta[i],
      se_log: se,
      ci95_low_log: beta[i] - crit * se,
      ci95_high_log: beta[i] + crit * se,
      multiplicative: Math.exp(beta[i]),
      multiplicative_ci95_low: Math.exp(beta[i] - crit * se),
      multiplicative_ci95_high: Math.exp(beta[i] + crit * se),
      t,
      p: tTwoSidedP(t, df),
    };
  });
  const r2 = 1 - sse / sst;
  return {
    n,
    df,
    r2,
    adjusted_r2: 1 - (1 - r2) * ((n - 1) / df),
    sse,
    coefficients,
  };
}

export function interpolateTrapezoid(series) {
  const rows = [...series].sort((a, b) => a.days - b.days);
  const values = rows.map((row) => row.value);
  const missing = values.filter((v) => v === null).length;
  for (let i = 0; i < values.length; i += 1) {
    if (values[i] !== null) continue;
    let prev = i - 1;
    let next = i + 1;
    while (prev >= 0 && values[prev] === null) prev -= 1;
    while (next < rows.length && values[next] === null) next += 1;
    if (prev >= 0 && next < rows.length) {
      const f = (rows[i].days - rows[prev].days) / (rows[next].days - rows[prev].days);
      values[i] = values[prev] + f * (values[next] - values[prev]);
    } else {
      values[i] = values[prev >= 0 ? prev : next];
    }
  }
  let integrated = 0;
  for (let i = 1; i < rows.length; i += 1) {
    integrated += (rows[i].days - rows[i - 1].days) * 24 * (values[i] + values[i - 1]) / 2;
  }
  return {
    integrated,
    observations: rows.length,
    interpolated_missing: missing,
    first_day: rows[0]?.days ?? null,
    last_day: rows.at(-1)?.days ?? null,
  };
}
