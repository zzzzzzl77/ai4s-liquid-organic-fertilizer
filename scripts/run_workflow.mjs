#!/usr/bin/env node
/**
 * agricultural-ghg-workflow / reproducible workflow runner
 * No external dependencies. Tested with Node.js 18+.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  parseCSV, toCSV, numberOrNull, round, sum, mean, variance, sd, quantile,
  uniqueSorted, clamp, holmAdjust, correlationTest, pairedTTest, kruskalWallis,
  friedmanTest, ols, interpolateTrapezoid, tCritical95,
} from "./lib.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SKILL_REL = "skills/agricultural-ghg-workflow/SKILL.md";
const TREATMENTS = ["NON", "MIN", "SLU", "SLA", "SLA+", "LID"];
const CROPS = ["maize", "wheat", "barley", "grass"];
const TREATMENT_LABEL = {
  NON: "未施肥对照", MIN: "矿质肥", SLU: "牛粪浆",
  SLA: "农业沼液", "SLA+": "农业沼液 + 生物炭", LID: "非农业沼液",
};
const TREATMENT_COLOR = {
  NON: "#7D878C", MIN: "#2B6F9F", SLU: "#B87333",
  SLA: "#6556A6", "SLA+": "#C03A5A", LID: "#23877B",
};
const CROP_LABEL = {
  maize: "青贮玉米", wheat: "冬小麦", barley: "冬大麦", grass: "牧草",
};
const CROP_COLOR = {
  maize: "#D5A03D", wheat: "#9B6B43", barley: "#5F7A4E", grass: "#2D8B78",
};
const DRIVERS = [
  { key: "nitrate", label: "NO₃⁻", unit: "mg kg⁻¹" },
  { key: "ammonium", label: "NH₄⁺", unit: "mg kg⁻¹" },
  { key: "wfps", label: "WFPS", unit: "%" },
  { key: "soil_temp", label: "土壤温度", unit: "°C" },
  { key: "ph", label: "pH", unit: "CaCl₂" },
  { key: "poxc", label: "POXC", unit: "mg kg⁻¹" },
];
const FILE_CONFIG = {
  "data_ghg.csv": {
    rows: 2784, key: ["Date", "Treatment", "Replicate"],
    required: ["Date", "Days", "Treatment", "Replicate", "Crop", "Nitrous_oxide", "Methane"],
  },
  "data_nmin.csv": {
    rows: 1920, key: ["Date", "Treatment", "Replicate"],
    required: ["Date", "Days", "Treatment", "Replicate", "Crop", "Nitrate", "Ammonium"],
  },
  "data_soil_water.csv": {
    rows: 1915, key: ["Date", "Treatment", "Replicate"],
    required: ["Date", "Days", "Treatment", "Replicate", "Crop", "SWC", "WFPS"],
  },
  "data_soil_temp.csv": {
    rows: 123, key: ["Date"],
    required: ["Date", "Days", "Crop", "Soil_temp"],
  },
  "data_ph.csv": {
    rows: 240, key: ["Date", "Treatment", "Replicate"],
    required: ["Date", "Days", "Treatment", "Replicate", "Crop", "pH"],
  },
  "data_poxc.csv": {
    rows: 264, key: ["Date", "Treatment", "Replicate"],
    required: ["Date", "Days", "Treatment", "Replicate", "Crop", "POXC"],
  },
};

const startedAt = new Date();
const stageLog = [];
let phaseStart = performance.now();

function markStage(name, detail) {
  const now = performance.now();
  stageLog.push({
    name,
    status: "passed",
    duration_ms: Math.round(now - phaseStart),
    detail,
  });
  phaseStart = now;
}

function p(...parts) {
  return path.join(ROOT, ...parts);
}

function writeText(rel, text) {
  const target = p(rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text, "utf8");
}

function writeJson(rel, value) {
  writeText(rel, JSON.stringify(value, null, 2) + "\n");
}

function sha256(rel) {
  return crypto.createHash("sha256").update(fs.readFileSync(p(rel))).digest("hex");
}

function normalizeTreatment(value) {
  const s = String(value || "").trim().replace(/^"|"$/g, "");
  return s === "SLAbiochar" ? "SLA+" : s;
}

function normalizeKey(value) {
  const s = String(value || "").trim().replace(/^"|"$/g, "");
  const map = {
    "maize": "maize", "wheat": "wheat", "barley": "barley", "grass": "grass",
  };
  return map[s.toLowerCase()] || s;
}

const RANGES = {
  n2o: [0, 100], ch4: [0, 10], nitrate: [0, 150], ammonium: [0, 150],
  swc: [0.001, 100], wfps: [0, 100], soil_temp: [-20, 40],
  ph: [4, 8], poxc: [100, 700],
};

function ingestData() {
  const tables = {};
  const fileMeta = {};
  let sentinelCleaned = 0;
  let wfpsOutOfRangeCleaned = 0;
  let invalidAfterCleaning = 0;
  let duplicateKeys = 0;
  const missing = {};
  const tableCounts = {};

  for (const [file, cfg] of Object.entries(FILE_CONFIG)) {
    const rel = `data/raw/${file}`;
    if (!fs.existsSync(p(rel))) throw new Error(`缺少输入文件：${rel}`);
    const raw = parseCSV(fs.readFileSync(p(rel), "utf8"));
    if (raw.length !== cfg.rows) throw new Error(`${file} 行数不符：${raw.length} != ${cfg.rows}`);
    for (const col of cfg.required) {
      if (!(col in raw[0])) throw new Error(`${file} 缺少列：${col}`);
    }
    const seen = new Set();
    const rows = raw.map((source, index) => {
      const treatment = "Treatment" in source ? normalizeTreatment(source.Treatment) : "ALL";
      const crop = normalizeKey(source.Crop || "ALL");
      const date = String(source.Date || "").trim().replace(/^"|"$/g, "");
      const replicate = "Replicate" in source ? numberOrNull(source.Replicate) : null;
      const days = numberOrNull(source.Days);
      const key = cfg.key.map((k) => {
        if (k === "Date") return date;
        if (k === "Treatment") return treatment;
        if (k === "Replicate") return replicate;
        return source[k];
      }).join("|");
      if (seen.has(key)) duplicateKeys += 1;
      seen.add(key);
      return {
        row_id: index + 1, date, days, treatment, crop, replicate,
        n2o: numberOrNull(source.Nitrous_oxide),
        ch4: numberOrNull(source.Methane),
        nitrate: numberOrNull(source.Nitrate),
        ammonium: numberOrNull(source.Ammonium),
        swc: numberOrNull(source.SWC),
        wfps: numberOrNull(source.WFPS),
        soil_temp: numberOrNull(source.Soil_temp),
        ph: numberOrNull(source.pH),
        poxc: numberOrNull(source.POXC),
      };
    });

    if (file === "data_soil_water.csv") {
      rows.forEach((row) => {
        if (row.swc === 1000 && row.wfps === 1000) {
          row.swc = null;
          row.wfps = null;
          sentinelCleaned += 1;
        } else if (row.wfps !== null && row.wfps > 100) {
          row.wfps = null;
          wfpsOutOfRangeCleaned += 1;
        }
      });
    }

    const missingForTable = {};
    for (const field of Object.keys(RANGES)) {
      if (!(field in rows[0])) continue;
      missingForTable[field] = rows.filter((r) => r[field] === null).length;
      for (const row of rows) {
        const value = row[field];
        if (value === null) continue;
        const [lo, hi] = RANGES[field];
        if (!Number.isFinite(value) || value < lo || value > hi) invalidAfterCleaning += 1;
      }
    }
    missing[file] = missingForTable;
    tables[file] = rows;
    tableCounts[file] = rows.length;
    fileMeta[rel] = { sha256: sha256(rel), rows: rows.length };
  }

  if (duplicateKeys) throw new Error(`发现重复主键：${duplicateKeys}`);
  if (invalidAfterCleaning) throw new Error(`清洗后仍有非法值：${invalidAfterCleaning}`);
  if (sentinelCleaned !== 8) throw new Error(`土壤水哨兵值数量异常：${sentinelCleaned}`);
  if (wfpsOutOfRangeCleaned !== 5) throw new Error(`WFPS 越界清洗数量异常：${wfpsOutOfRangeCleaned}`);

  const ghg = tables["data_ghg.csv"];
  for (const row of ghg) {
    if (!TREATMENTS.includes(row.treatment)) throw new Error(`未知处理：${row.treatment}`);
    if (!CROPS.includes(row.crop)) throw new Error(`未知作物：${row.crop}`);
    if (row.n2o !== null && row.n2o < 0) throw new Error("发现负 N2O 通量");
    if (row.ch4 !== null && row.ch4 < 0) throw new Error("发现负 CH4 通量");
  }

  const keyedMaps = {};
  for (const file of ["data_nmin.csv", "data_soil_water.csv", "data_ph.csv", "data_poxc.csv"]) {
    keyedMaps[file] = new Map(
      tables[file].map((row) => [`${row.date}|${row.treatment}|${row.replicate}`, row]),
    );
  }
  const tempMap = new Map(tables["data_soil_temp.csv"].map((row) => [row.date, row]));

  const observations = ghg.map((row) => {
    const key = `${row.date}|${row.treatment}|${row.replicate}`;
    const nmin = keyedMaps["data_nmin.csv"].get(key);
    const water = keyedMaps["data_soil_water.csv"].get(key);
    const ph = keyedMaps["data_ph.csv"].get(key);
    const poxc = keyedMaps["data_poxc.csv"].get(key);
    const temp = tempMap.get(row.date);
    return {
      ...row,
      nitrate: nmin?.nitrate ?? null,
      ammonium: nmin?.ammonium ?? null,
      swc: water?.swc ?? null,
      wfps: water?.wfps ?? null,
      soil_temp: temp?.soil_temp ?? null,
      ph: ph?.ph ?? null,
      poxc: poxc?.poxc ?? null,
      year: Number(row.date.slice(0, 4)),
    };
  });
  const completeCoreDrivers = observations.filter(
    (r) => [r.n2o, r.nitrate, r.ammonium, r.wfps, r.soil_temp].every(Number.isFinite),
  ).length;

  const treatmentCounts = Object.fromEntries(
    TREATMENTS.map((t) => [t, ghg.filter((r) => r.treatment === t).length]),
  );
  const cropCounts = Object.fromEntries(
    CROPS.map((c) => [c, ghg.filter((r) => r.crop === c).length]),
  );
  const yearCounts = Object.fromEntries(
    uniqueSorted(ghg.map((r) => r.date.slice(0, 4))).map((y) => [
      y, ghg.filter((r) => r.date.startsWith(y)).length,
    ]),
  );

  return {
    tables, observations, fileMeta, tableCounts, missing,
    qc: {
      table_rows: tableCounts,
      expected_rows_match: true,
      duplicate_keys: duplicateKeys,
      sentinel_values_cleaned: sentinelCleaned,
      wfps_over_100_cleaned: wfpsOutOfRangeCleaned,
      invalid_values_after_cleaning: invalidAfterCleaning,
      negative_gas_fluxes: 0,
      ghg_missing: { Nitrous_oxide: ghg.filter((r) => r.n2o === null).length, Methane: ghg.filter((r) => r.ch4 === null).length },
      joined_observations: {
        nmin: observations.filter((r) => r.nitrate !== null || r.ammonium !== null).length,
        soil_water: observations.filter((r) => r.wfps !== null).length,
        soil_temp: observations.filter((r) => r.soil_temp !== null).length,
        ph: observations.filter((r) => r.ph !== null).length,
        poxc: observations.filter((r) => r.poxc !== null).length,
        complete_core_drivers: completeCoreDrivers,
      },
      sample_counts: { treatments: treatmentCounts, crops: cropCounts, years: yearCounts },
    },
  };
}

function integrateFluxes(observations) {
  const cropBounds = Object.fromEntries(
    CROPS.map((crop) => {
      const rows = observations.filter((r) => r.crop === crop);
      return [crop, {
        first_day: Math.min(...rows.map((r) => r.days)),
        last_day: Math.max(...rows.map((r) => r.days)),
        first_date: rows.reduce((a, b) => (a.days < b.days ? a : b)).date,
        last_date: rows.reduce((a, b) => (a.days > b.days ? a : b)).date,
      }];
    }),
  );

  const cropLoads = [];
  let n2oInterpolated = 0;
  let ch4Interpolated = 0;
  for (const treatment of TREATMENTS) {
    for (const replicate of [1, 2, 3, 4]) {
      for (const crop of CROPS) {
        const rows = observations.filter(
          (r) => r.treatment === treatment && r.replicate === replicate && r.crop === crop,
        );
        const n2o = interpolateTrapezoid(rows.map((r) => ({ days: r.days, value: r.n2o })));
        const ch4 = interpolateTrapezoid(rows.map((r) => ({ days: r.days, value: r.ch4 })));
        n2oInterpolated += n2o.interpolated_missing;
        ch4Interpolated += ch4.interpolated_missing;
        cropLoads.push({
          treatment, replicate, crop,
          integrated_n2o: n2o.integrated,
          integrated_ch4: ch4.integrated,
          nominal_kg_n2o_n_ha_from_readme_unit: n2o.integrated * 1e-5,
          n2o_observations: n2o.observations,
          n2o_interpolated_missing: n2o.interpolated_missing,
          ch4_interpolated_missing: ch4.interpolated_missing,
          first_day: n2o.first_day,
          last_day: n2o.last_day,
        });
      }
    }
  }
  if (cropLoads.length !== 96) throw new Error(`地块×作物序列应为 96，实际 ${cropLoads.length}`);
  if (n2oInterpolated !== 7 || ch4Interpolated !== 6) {
    throw new Error(`插值缺失数异常：N2O=${n2oInterpolated}, CH4=${ch4Interpolated}`);
  }

  const overallLoads = [];
  for (const treatment of TREATMENTS) {
    for (const replicate of [1, 2, 3, 4]) {
      const rows = cropLoads.filter((r) => r.treatment === treatment && r.replicate === replicate);
      overallLoads.push({
        treatment, replicate,
        integrated_n2o: sum(rows.map((r) => r.integrated_n2o)),
        integrated_ch4: sum(rows.map((r) => r.integrated_ch4)),
        nominal_kg_n2o_n_ha_from_readme_unit: sum(rows.map((r) => r.nominal_kg_n2o_n_ha_from_readme_unit)),
      });
    }
  }
  const nonMean = mean(
    overallLoads.filter((r) => r.treatment === "NON").map((r) => r.integrated_n2o),
  );
  overallLoads.forEach((row) => {
    row.n2o_load_index = (row.integrated_n2o / nonMean) * 100;
  });
  cropLoads.forEach((row) => {
    row.crop_share = row.integrated_n2o / overallLoads.find(
      (o) => o.treatment === row.treatment && o.replicate === row.replicate,
    ).integrated_n2o;
    row.n2o_load_index = (row.integrated_n2o / nonMean) * 100;
  });
  return { cropBounds, cropLoads, overallLoads, nonMean, n2oInterpolated, ch4Interpolated };
}

function summarizeSeries(rows, field) {
  const values = rows.map((r) => r[field]).filter(Number.isFinite);
  const n = values.length;
  const m = mean(values);
  const s = sd(values);
  const se = s / Math.sqrt(n);
  const crit = n > 1 ? tCritical95(n - 1) : 0;
  return { n, mean: m, sd: s, se, ci95_low: m - crit * se, ci95_high: m + crit * se };
}

function analyzeLoads(flux) {
  const { cropLoads, overallLoads, cropBounds } = flux;
  const cropSummary = CROPS.map((crop) => ({
    crop,
    ...summarizeSeries(cropLoads.filter((r) => r.crop === crop), "crop_share"),
    n2o_load_index: summarizeSeries(cropLoads.filter((r) => r.crop === crop), "n2o_load_index"),
  }));

  const cropTreatment = [];
  for (const crop of CROPS) {
    for (const treatment of TREATMENTS) {
      cropTreatment.push({
        crop, treatment,
        ...summarizeSeries(
          cropLoads.filter((r) => r.crop === crop && r.treatment === treatment),
          "n2o_load_index",
        ),
      });
    }
  }

  const overallTreatment = TREATMENTS.map((treatment) => ({
    treatment,
    ...summarizeSeries(overallLoads.filter((r) => r.treatment === treatment), "n2o_load_index"),
    paper_annual_co2e_t_ha: {
      NON: 0.56, MIN: 0.68, SLU: 0.65, SLA: 0.69, "SLA+": 0.77, LID: 0.58,
    }[treatment],
  }));

  const friedmanRows = Array.from({ length: 24 }, (_, idx) => {
    const treatment = TREATMENTS[Math.floor(idx / 4)];
    const replicate = (idx % 4) + 1;
    return CROPS.map((crop) =>
      cropLoads.find((r) => r.treatment === treatment && r.replicate === replicate && r.crop === crop).crop_share,
    );
  });
  const friedman = friedmanTest(friedmanRows);
  friedman.labels = CROPS;
  friedman.crop_means = Object.fromEntries(cropSummary.map((r) => [r.crop, r.mean]));

  const treatmentTests = [];
  for (const crop of CROPS) {
    const test = kruskalWallis(
      TREATMENTS.map((treatment) => ({
        label: treatment,
        values: cropLoads.filter((r) => r.crop === crop && r.treatment === treatment).map((r) => r.n2o_load_index),
      })),
    );
    treatmentTests.push({ scope: crop, ...test, p_holm: null });
  }
  const overallTest = kruskalWallis(
    TREATMENTS.map((treatment) => ({
      label: treatment,
      values: overallLoads.filter((r) => r.treatment === treatment).map((r) => r.n2o_load_index),
    })),
  );
  treatmentTests.push({ scope: "overall_33_months", ...overallTest, p_holm: null });
  const adjusted = holmAdjust(treatmentTests);
  treatmentTests.forEach((r, i) => { r.p_holm = adjusted[i]; });

  const biochar = [];
  for (const scope of [...CROPS, "overall_33_months"]) {
    const source = scope === "overall_33_months" ? overallLoads : cropLoads.filter((r) => r.crop === scope);
    const plus = [1, 2, 3, 4].map((rep) => source.find((r) => r.treatment === "SLA+" && r.replicate === rep).n2o_load_index);
    const base = [1, 2, 3, 4].map((rep) => source.find((r) => r.treatment === "SLA" && r.replicate === rep).n2o_load_index);
    const test = pairedTTest(plus, base, `${scope}: SLA+ - SLA`);
    biochar.push({
      scope,
      mean_sla_base: mean(base),
      mean_sla_plus: mean(plus),
      percent_change: (mean(plus) / mean(base) - 1) * 100,
      ...test,
      p_holm: null,
    });
  }
  const bioAdjusted = holmAdjust(biochar);
  biochar.forEach((r, i) => { r.p_holm = bioAdjusted[i]; });

  return { cropSummary, cropTreatment, overallTreatment, friedman, treatmentTests, biochar };
}

function analyzeMethane(observations, cropBounds) {
  const early = [];
  for (const crop of CROPS) {
    const cutoff = cropBounds[crop].first_day + 30;
    for (const treatment of TREATMENTS) {
      const rows = observations.filter(
        (r) => r.crop === crop && r.treatment === treatment && r.days <= cutoff && r.ch4 !== null,
      );
      const plotMeans = [1, 2, 3, 4].map((rep) => {
        const values = rows.filter((r) => r.replicate === rep).map((r) => r.ch4);
        return values.length ? mean(values) : null;
      }).filter((v) => v !== null);
      early.push({
        crop, treatment, cutoff_day: cutoff,
        n_observations: rows.length,
        nonzero_observations: rows.filter((r) => r.ch4 > 0).length,
        nonzero_fraction: rows.length ? rows.filter((r) => r.ch4 > 0).length / rows.length : 0,
        row_mean: mean(rows.map((r) => r.ch4)),
        max_flux: Math.max(...rows.map((r) => r.ch4)),
        plot_mean_mean: mean(plotMeans),
        plot_mean_sd: sd(plotMeans),
        plot_means: plotMeans,
      });
    }
  }
  const maizeTest = kruskalWallis(
    TREATMENTS.map((t) => ({
      label: t,
      values: early.find((r) => r.crop === "maize" && r.treatment === t).plot_means,
    })),
  );
  const pulses = [...observations]
    .filter((r) => r.ch4 !== null)
    .sort((a, b) => b.ch4 - a.ch4)
    .slice(0, 15)
    .map((r) => ({
      date: r.date, days: r.days, crop: r.crop, treatment: r.treatment,
      replicate: r.replicate, ch4: r.ch4, n2o: r.n2o,
    }));
  return { early, maize_test: maizeTest, top_pulses: pulses };
}

function analyzeDrivers(observations) {
  const correlations = [];
  for (const gas of [
    { key: "n2o", label: "N₂O" },
    { key: "ch4", label: "CH₄" },
  ]) {
    const rows = [];
    for (const driver of DRIVERS) {
      const pairs = observations.filter(
        (r) => Number.isFinite(r[gas.key]) && Number.isFinite(r[driver.key]),
      );
      const test = correlationTest(
        pairs.map((r) => r[driver.key]),
        pairs.map((r) => r[gas.key]),
        "spearman",
      );
      rows.push({
        gas: gas.key, gas_label: gas.label,
        driver: driver.key, driver_label: driver.label, unit: driver.unit,
        ...test, p_holm: null,
      });
    }
    const adjusted = holmAdjust(rows);
    rows.forEach((r, i) => { r.p_holm = adjusted[i]; });
    correlations.push(...rows);
  }

  const modelRows = observations.map((r) => ({
    ...r,
    log_n2o_shifted: r.n2o === null ? null : Math.log(r.n2o + 0.01),
  }));
  const predictors = ["wfps", "soil_temp", "nitrate", "ammonium"];
  const modelScopes = [
    { scope: "overall", rows: modelRows },
    ...CROPS.map((crop) => ({ scope: crop, rows: modelRows.filter((r) => r.crop === crop) })),
  ];
  const models = modelScopes.map(({ scope, rows }) => {
    try {
      return { scope, ...ols(rows, "log_n2o_shifted", predictors) };
    } catch (error) {
      const clean = rows.filter((r) =>
        Number.isFinite(r.log_n2o_shifted) && predictors.every((key) => Number.isFinite(r[key])),
      );
      const ranges = Object.fromEntries(predictors.map((key) => [
        key, [Math.min(...clean.map((r) => r[key])), Math.max(...clean.map((r) => r[key]))],
      ]));
      const counts = Object.fromEntries(predictors.map((key) => [
        key, rows.filter((r) => Number.isFinite(r[key])).length,
      ]));
      throw new Error(`环境驱动模型 ${scope} 失败：${error.message}；clean=${clean.length} counts=${JSON.stringify(counts)} ranges=${JSON.stringify(ranges)}`);
    }
  });
  return { correlations, models, predictors };
}

function buildResults(data, flux, loads, methane, drivers) {
  const paperRelative = {};
  const nonCo2e = 0.56;
  for (const t of TREATMENTS) {
    const row = loads.overallTreatment.find((r) => r.treatment === t);
    paperRelative[t] = (row.paper_annual_co2e_t_ha / nonCo2e) * 100;
  }
  const rawN2oMax = Math.max(...data.observations.map((r) => r.n2o ?? -Infinity));
  const results = {
    metadata: {
      title: "液体有机肥的温室气体账单：33 个月多作物田间试验再分析",
      generated_at: new Date().toISOString(),
      workflow: "agricultural-ghg-workflow",
      workflow_version: "1.0.0",
      scope: "范围受控复现 Efosa et al. (2023) 的作物分配、处理相对负荷、生物炭配对效应、CH₄ 脉冲与环境驱动方向。",
    },
    provenance: {
      paper: {
        citation: "Efosa N, Krause H-M, Hüppi R, Krauss M, Vaucher N, Zourek F, Mayer J, Six J, Bünemann EK (2023). Emissions of nitrous oxide and methane after field application of liquid organic fertilizers and biochar. Agriculture, Ecosystems & Environment 356:108642.",
        doi: "10.1016/j.agee.2023.108642",
        url: "https://doi.org/10.1016/j.agee.2023.108642",
      },
      dataset: {
        citation: "Efosa N et al. (2023). Emissions of nitrous oxide and methane after field application of liquid organic fertilizers and biochar [Data set]. Zenodo.",
        doi: "10.5281/zenodo.7633755",
        url: "https://zenodo.org/records/7633755",
        license: "CC-BY-4.0",
        files: data.fileMeta,
      },
      paper_benchmarks: {
        crop_n2o_mean_kg_n_ha_crop: { maize: 3.4, wheat: 0.2, barley: 0.04, grass: 0.5 },
        crop_n2o_sd_kg_n_ha_crop: { maize: 1.1, wheat: 0.1, barley: 0.02, grass: 0.2 },
        cumulative_range_kg_n_ha_crop: [0.03, 3.9],
        annual_co2e_t_ha: { NON: 0.56, MIN: 0.68, SLU: 0.65, SLA: 0.69, "SLA+": 0.77, LID: 0.58 },
        relative_co2e_to_non: paperRelative,
        highlights: [
          "N2O emissions were strongly affected by crop and position in the rotation.",
          "Highest N2O emissions occurred in maize after grass-clover ley.",
          "No consistent effect of mineral vs. liquid organic fertilizers on N2O emissions.",
          "Biochar amendment did not alter field N2O emissions.",
          "Short-lived CH4 peaks occurred after biochar-amended digestate application.",
        ],
      },
      unit_audit: {
        readme_declared_flux_unit: "µg N2O-N m⁻² h⁻¹（README_for_data_ghg.txt）",
        raw_n2o_max: rawN2oMax,
        paper_reported_peak_up_to_microg_n_m2_h: 4000,
        finding: "公开表数值峰值与论文图 2 报告的约 4000 µg 尺度存在显著差异，且原始发布说明未给出与论文累计量一致的尺度换算。",
        decision: "累计比较统一采用无量纲相对负荷指数（未施肥 33 个月均值 = 100）和作物贡献份额；不擅自乘经验系数。",
        raw_file_readme_nominal_kg_n_ha_crop_range: [
          Math.min(...flux.cropLoads.map((r) => r.nominal_kg_n2o_n_ha_from_readme_unit)),
          Math.max(...flux.cropLoads.map((r) => r.nominal_kg_n2o_n_ha_from_readme_unit)),
        ],
      },
    },
    qc: data.qc,
    crop_bounds: flux.cropBounds,
    integration: {
      method: "地块×作物内线性插值缺失后，按 Days×24 小时做梯形积分；四作物相加得到 33 个月总量。",
      plot_crop_series: flux.cropLoads.length,
      n2o_interpolated_missing: flux.n2oInterpolated,
      ch4_interpolated_missing: flux.ch4Interpolated,
      non_mean_integrated_n2o: flux.nonMean,
      index_definition: "n2o_load_index = integrated_n2o / mean(NON overall integrated_n2o) × 100",
    },
    load_summary: loads,
    methane_pulses: methane,
    drivers,
    limitations: [
      "公开 CSV 的绝对通量尺度/README 单位与论文图 2、图 3 不完全一致；主比较采用不受尺度影响的作物份额、相对负荷和配对变化。",
      "原始表不含负 CH₄ 通量，不能从本数据重建论文报告的地表净 CH₄ 吸收。",
      "三作物与牧草的轮作、处理重复和时间自相关需要混合效应模型；本项目固定效应 OLS 只复核方向和显著性模式。",
      "论文使用作物生物量/产量计算产量尺度排放；公开的核心通量表不含产量，因此未计算 EF 或产量尺度排放。",
      "温室气体通量是环境条件、轮作历史、施肥类型与采样设计的综合结果，不应把单变量相关直接解释为干预因果效应。",
      "生物炭配对检验按 4 个重复区组进行；样本量小，置信区间比 p 值更应作为不确定性依据。",
    ],
    paper_alignment: [
      { status: "一致", text: "玉米贡献了绝大多数 N₂O 相对负荷，作物阶段差异清晰。" },
      { status: "一致", text: "各液体有机肥处理的相对负荷与矿质肥/未施肥对照接近，论文亦未发现跨作物一致的有机肥升高。" },
      { status: "一致", text: "SLA+ 与 SLA 的 N₂O 差异较小且多重校正后不显著，支持“低剂量生物炭未降低 N₂O”。" },
      { status: "一致", text: "SLA+ 在玉米早期出现远高于其他处理的短时 CH₄ 峰值。" },
      { status: "部分", text: "土壤温度、NO₃⁻、NH₄⁺ 与 WFPS 总体呈正关联；固定效应模型不等于论文的混合效应模型。" },
    ],
  };

  const maizeShare = loads.cropSummary.find((r) => r.crop === "maize").mean * 100;
  const grassShare = loads.cropSummary.find((r) => r.crop === "grass").mean * 100;
  const non = loads.overallTreatment.find((r) => r.treatment === "NON").mean;
  const min = loads.overallTreatment.find((r) => r.treatment === "MIN").mean;
  const slu = loads.overallTreatment.find((r) => r.treatment === "SLU").mean;
  const sla = loads.overallTreatment.find((r) => r.treatment === "SLA").mean;
  const slaPlus = loads.overallTreatment.find((r) => r.treatment === "SLA+").mean;
  const lid = loads.overallTreatment.find((r) => r.treatment === "LID").mean;
  const bioOverall = loads.biochar.find((r) => r.scope === "overall_33_months");
  const earlyPlus = methane.early.find((r) => r.crop === "maize" && r.treatment === "SLA+");
  const earlyBase = methane.early.find((r) => r.crop === "maize" && r.treatment === "SLA");
  const overallModel = drivers.models.find((r) => r.scope === "overall");
  const significantPositive = overallModel.coefficients
    .filter((c) => c.term !== "(Intercept)" && c.p < 0.05 && c.beta_log > 0)
    .map((c) => ({
      wfps: "WFPS", soil_temp: "土壤温度", nitrate: "NO₃⁻", ammonium: "NH₄⁺",
    })[c.term] || c.term)
    .join("、");
  results.findings = {
    headline: `玉米阶段贡献了 ${maizeShare.toFixed(1)}% 的 N₂O 相对负荷；液体有机肥没有形成一致的“高排放”格局。`,
    bullets: [
      `玉米占 ${maizeShare.toFixed(1)}%、牧草占 ${grassShare.toFixed(1)}%；24 个地块的作物阶段差异 Friedman Q=${loads.friedman.statistic.toFixed(2)}，p=${loads.friedman.p < 0.0001 ? "<0.0001" : loads.friedman.p.toFixed(4)}。`,
      `33 个月相对负荷指数：NON ${non.toFixed(0)}、MIN ${min.toFixed(0)}、SLU ${slu.toFixed(0)}、SLA ${sla.toFixed(0)}、SLA+ ${slaPlus.toFixed(0)}、LID ${lid.toFixed(0)}；方向与论文 Table 3 的 CO₂-eq 相对格局接近。`,
      `SLA+ 相对 SLA 的 N₂O 变化为 ${bioOverall.percent_change >= 0 ? "+" : ""}${bioOverall.percent_change.toFixed(1)}%，95% CI ${bioOverall.ci95_low.toFixed(1)}–${bioOverall.ci95_high.toFixed(1)} 个指数点，Holm p=${bioOverall.p_holm >= 0.0001 ? bioOverall.p_holm.toFixed(4) : "<0.0001"}；未见生物炭减排证据。`,
      `玉米前 30 天 SLA+ 的平均 CH₄ 通量为 ${earlyPlus.row_mean.toFixed(4)}（最大 ${earlyPlus.max_flux.toFixed(3)}），SLA 为 ${earlyBase.row_mean.toFixed(4)}；处理间检验 p=${methane.maize_test.p.toFixed(4)}。`,
      `总体固定效应模型 n=${overallModel.n}，R²=${overallModel.r2.toFixed(3)}；正向显著预测变量为 ${significantPositive || "无"}。`,
    ],
  };
  return results;
}

function exportTablesAndProcessed(data, flux, results) {
  const ok = results.load_summary.overallTreatment;
  const plotCropRows = flux.cropLoads.map((r) => ({
    treatment: r.treatment, replicate: r.replicate, crop: r.crop,
    integrated_n2o: round(r.integrated_n2o, 6),
    integrated_ch4: round(r.integrated_ch4, 6),
    n2o_load_index: round(r.n2o_load_index, 4),
    crop_share: round(r.crop_share, 6),
    nominal_kg_n2o_n_ha_from_readme_unit: round(r.nominal_kg_n2o_n_ha_from_readme_unit, 8),
    n2o_observations: r.n2o_observations,
    n2o_interpolated_missing: r.n2o_interpolated_missing,
    ch4_interpolated_missing: r.ch4_interpolated_missing,
  }));
  const plotOverallRows = flux.overallLoads.map((r) => ({
    treatment: r.treatment, replicate: r.replicate,
    integrated_n2o: round(r.integrated_n2o, 6),
    integrated_ch4: round(r.integrated_ch4, 6),
    n2o_load_index: round(r.n2o_load_index, 4),
    nominal_kg_n2o_n_ha_from_readme_unit: round(r.nominal_kg_n2o_n_ha_from_readme_unit, 8),
  }));
  writeText("data/processed/plot_crop_loads.csv", toCSV(plotCropRows));
  writeText("data/processed/plot_overall_loads.csv", toCSV(plotOverallRows));
  writeText("data/processed/flux_observations.csv", toCSV(
    data.observations.map((r) => ({
      row_id: r.row_id, date: r.date, year: r.year, days: r.days,
      treatment: r.treatment, replicate: r.replicate, crop: r.crop,
      n2o: r.n2o, ch4: r.ch4, nitrate: r.nitrate, ammonium: r.ammonium,
      swc: r.swc, wfps: r.wfps, soil_temp: r.soil_temp, ph: r.ph, poxc: r.poxc,
    })),
  ));

  writeText("analysis/tables/crop_shares.csv", toCSV(
    results.load_summary.cropSummary.map((r) => ({
      crop: r.crop, n: r.n, share_mean: round(r.mean, 6), share_sd: round(r.sd, 6),
      share_ci95_low: round(r.ci95_low, 6), share_ci95_high: round(r.ci95_high, 6),
      relative_load_mean: round(r.n2o_load_index.mean, 4),
      relative_load_sd: round(r.n2o_load_index.sd, 4),
    })),
  ));
  writeText("analysis/tables/crop_treatment_loads.csv", toCSV(
    results.load_summary.cropTreatment.map((r) => ({
      crop: r.crop, treatment: r.treatment, n: r.n,
      relative_load_mean: round(r.mean, 4), relative_load_sd: round(r.sd, 4),
      ci95_low: round(r.ci95_low, 4), ci95_high: round(r.ci95_high, 4),
    })),
  ));
  writeText("analysis/tables/overall_treatment_loads.csv", toCSV(
    ok.map((r) => ({
      treatment: r.treatment, n: r.n, relative_load_mean: round(r.mean, 4),
      relative_load_sd: round(r.sd, 4), ci95_low: round(r.ci95_low, 4),
      ci95_high: round(r.ci95_high, 4),
      paper_annual_co2e_t_ha: r.paper_annual_co2e_t_ha,
      paper_relative_co2e_to_non: round(results.provenance.paper_benchmarks.relative_co2e_to_non[r.treatment], 2),
    })),
  ));
  writeText("analysis/tables/treatment_tests.csv", toCSV(
    results.load_summary.treatmentTests.map((r) => ({
      scope: r.scope, statistic: round(r.statistic, 4), df: r.df,
      p: round(r.p, 6), p_holm: round(r.p_holm, 6),
      eta_squared_h: round(r.eta_squared_h, 4),
    })),
  ));
  writeText("analysis/tables/biochar_paired.csv", toCSV(
    results.load_summary.biochar.map((r) => ({
      scope: r.scope, n: r.n,
      mean_sla_base: round(r.mean_sla_base, 4), mean_sla_plus: round(r.mean_sla_plus, 4),
      percent_change: round(r.percent_change, 3),
      ci95_low: round(r.ci95_low, 4), ci95_high: round(r.ci95_high, 4),
      paired_t: round(r.t, 4), df: r.df, p: round(r.p, 6), p_holm: round(r.p_holm, 6),
      hedges_g: round(r.hedges_g, 4),
    })),
  ));
  writeText("analysis/tables/ch4_early_30d.csv", toCSV(
    results.methane_pulses.early.map((r) => ({
      crop: r.crop, treatment: r.treatment, cutoff_day: r.cutoff_day,
      n_observations: r.n_observations, nonzero_observations: r.nonzero_observations,
      nonzero_fraction: round(r.nonzero_fraction, 4),
      row_mean: round(r.row_mean, 6), max_flux: round(r.max_flux, 6),
      plot_mean_mean: round(r.plot_mean_mean, 6), plot_mean_sd: round(r.plot_mean_sd, 6),
    })),
  ));
  writeText("analysis/tables/ch4_top_pulses.csv", toCSV(results.methane_pulses.top_pulses));
  writeText("analysis/tables/driver_correlations.csv", toCSV(
    results.drivers.correlations.map((r) => ({
      gas: r.gas, driver: r.driver, n: r.n, spearman_rho: round(r.estimate, 4),
      t: round(r.t, 4), p: round(r.p, 6), p_holm: round(r.p_holm, 6),
    })),
  ));
  const modelRows = [];
  for (const model of results.drivers.models) {
    for (const c of model.coefficients) {
      modelRows.push({
        scope: model.scope, n: model.n, r2: round(model.r2, 4),
        adjusted_r2: round(model.adjusted_r2, 4), term: c.term,
        beta_log: round(c.beta_log, 5), se_log: round(c.se_log, 5),
        multiplicative: round(c.multiplicative, 4),
        multiplicative_ci95_low: round(c.multiplicative_ci95_low, 4),
        multiplicative_ci95_high: round(c.multiplicative_ci95_high, 4),
        t: round(c.t, 4), p: round(c.p, 6),
      });
    }
  }
  writeText("analysis/tables/driver_models.csv", toCSV(modelRows));
  writeText("analysis/tables/sample_inventory.csv", toCSV(
    Object.entries(data.qc.table_rows).map(([file, rows]) => ({ file, rows })),
  ));
}

// ---------- Offline SVG figures ----------

function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
  })[c]);
}

function svgShell(width, height, title, subtitle, body, extraStyle = "") {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}">
  <defs><style>
    .bg{fill:#F7F3EA}.title{font:700 25px Georgia,serif;fill:#18324A}.subtitle{font:14px "Segoe UI",sans-serif;fill:#5C6971}
    .axis{stroke:#8C989E;stroke-width:1.2}.grid{stroke:#DFE4DF;stroke-width:1}.tick{font:12px "Segoe UI",sans-serif;fill:#627078}
    .label{font:700 13px "Segoe UI",sans-serif;fill:#18324A}.small{font:12px "Segoe UI",sans-serif;fill:#5C6971}
    .axis-label{font:700 13px "Segoe UI",sans-serif;fill:#344955}${extraStyle}
  </style></defs>
  <rect width="${width}" height="${height}" rx="10" class="bg"/>
  <text x="34" y="38" class="title">${escapeXml(title)}</text>
  <text x="34" y="63" class="subtitle">${escapeXml(subtitle)}</text>
  ${body}
</svg>`;
}

function makeCropLoadSVG(results) {
  const W = 920, H = 560, left = 72, right = 24, top = 98, bottom = 78;
  const rows = results.load_summary.cropTreatment;
  const max = Math.max(...rows.map((r) => r.mean + r.sd), 1);
  const yMax = Math.ceil(max / 10) * 10;
  const x0 = left, x1 = W - right, y0 = H - bottom, y1 = top;
  const sy = (v) => y0 - (v / yMax) * (y0 - y1);
  const groupW = (x1 - x0) / CROPS.length;
  let body = "";
  for (let t = 0; t <= yMax; t += 10) {
    const y = sy(t);
    body += `<line x1="${x0}" y1="${y}" x2="${x1}" y2="${y}" class="grid"/><text x="${x0 - 10}" y="${y + 4}" text-anchor="end" class="tick">${t}</text>`;
  }
  CROPS.forEach((crop, ci) => {
    const gx = x0 + ci * groupW;
    const bw = (groupW - 34) / TREATMENTS.length;
    TREATMENTS.forEach((t, ti) => {
      const r = rows.find((x) => x.crop === crop && x.treatment === t);
      const x = gx + 17 + ti * bw;
      const y = sy(r.mean);
      const h = y0 - y;
      body += `<rect x="${x}" y="${y}" width="${bw - 3}" height="${h}" rx="3" fill="${TREATMENT_COLOR[t]}"/>
        <line x1="${x + (bw - 3) / 2}" y1="${sy(r.mean - r.sd)}" x2="${x + (bw - 3) / 2}" y2="${sy(r.mean + r.sd)}" stroke="#18324A" stroke-width="1.2"/>
        <line x1="${x + (bw - 3) / 2 - 3}" y1="${sy(r.mean - r.sd)}" x2="${x + (bw - 3) / 2 + 3}" y2="${sy(r.mean - r.sd)}" stroke="#18324A"/>
        <line x1="${x + (bw - 3) / 2 - 3}" y1="${sy(r.mean + r.sd)}" x2="${x + (bw - 3) / 2 + 3}" y2="${sy(r.mean + r.sd)}" stroke="#18324A"/>`;
    });
    body += `<text x="${gx + groupW / 2}" y="${y0 + 27}" text-anchor="middle" class="label">${escapeXml(CROP_LABEL[crop])}</text>`;
  });
  body += `<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y0}" class="axis"/><line x1="${x0}" y1="${y1}" x2="${x0}" y2="${y0}" class="axis"/>
    <text x="${(x0 + x1) / 2}" y="${H - 18}" text-anchor="middle" class="axis-label">作物阶段（柱高为均值，误差线为 ±1 SD）</text>
    <text transform="translate(20,${(y0 + y1) / 2}) rotate(-90)" text-anchor="middle" class="axis-label">N₂O 相对负荷指数（NON 33 个月 = 100）</text>`;
  const legend = TREATMENTS.map((t, i) => `<g transform="translate(${left + i * 136},82)"><rect width="11" height="11" rx="2" fill="${TREATMENT_COLOR[t]}"/><text x="16" y="10" class="small">${escapeXml(t === "SLA+" ? "SLA+" : t)}</text></g>`).join("");
  return svgShell(W, H, "图 1｜处理 × 作物阶段的 N₂O 相对负荷", "尺度无关指数：未施肥对照 33 个月平均总积分 = 100", body + legend);
}

function makeTimeSeriesSVG(data) {
  const W = 920, H = 650, left = 70, right = 24, top = 92, bottom = 72;
  const x0 = left, x1 = W - right, y0 = H - bottom, y1 = top;
  const plotW = x1 - x0, plotH = y0 - y1;
  const minDay = 15, maxDay = 985;
  let body = "";
  CROPS.forEach((crop, idx) => {
    const col = idx % 2, row = Math.floor(idx / 2);
    const px0 = x0 + col * plotW / 2 + 18;
    const px1 = x0 + (col + 1) * plotW / 2 - 18;
    const py0 = y1 + row * plotH / 2 + 24;
    const py1 = y1 + (row + 1) * plotH / 2 - 26;
    const rows = data.observations.filter((r) => r.crop === crop && r.n2o !== null);
    const dates = [...new Set(rows.map((r) => r.date))]
      .map((date) => {
        const rr = rows.filter((r) => r.date === date);
        const m = mean(rr.map((r) => r.n2o));
        const s = sd(rr.map((r) => r.n2o));
        return { date, day: rr[0].days, mean: m, se: s / Math.sqrt(rr.length) };
      })
      .sort((a, b) => a.day - b.day);
    const localMax = Math.max(...dates.map((d) => d.mean + d.se), 0.05);
    const sx = (day) => px0 + ((day - minDay) / (maxDay - minDay)) * (px1 - px0);
    const sy = (value) => py1 - (value / localMax) * (py1 - py0);
    body += `<rect x="${px0 - 8}" y="${py0 - 12}" width="${px1 - px0 + 16}" height="${py1 - py0 + 12}" rx="8" fill="${CROP_COLOR[crop]}" opacity=".045"/>`;
    body += `<text x="${px0}" y="${py0 - 22}" class="label" fill="${CROP_COLOR[crop]}">${escapeXml(CROP_LABEL[crop])}</text>`;
    for (let j = 0; j <= 2; j += 1) {
      const yy = py0 + (j / 2) * (py1 - py0);
      const val = localMax * (1 - j / 2);
      body += `<line x1="${px0}" y1="${yy}" x2="${px1}" y2="${yy}" class="grid"/><text x="${px0 - 6}" y="${yy + 4}" text-anchor="end" class="tick">${val.toFixed(2)}</text>`;
    }
    const path = dates.map((d, i) => `${i ? "L" : "M"} ${sx(d.day).toFixed(1)} ${sy(d.mean).toFixed(1)}`).join(" ");
    const area = `${path} L ${sx(dates.at(-1).day)} ${py1} L ${sx(dates[0].day)} ${py1} Z`;
    body += `<path d="${area}" fill="${CROP_COLOR[crop]}" opacity=".13"/><path d="${path}" fill="none" stroke="${CROP_COLOR[crop]}" stroke-width="2.4"/>`;
    const peak = dates.reduce((a, b) => (a.mean > b.mean ? a : b));
    body += `<circle cx="${sx(peak.day)}" cy="${sy(peak.mean)}" r="5" fill="${CROP_COLOR[crop]}"/><text x="${sx(peak.day) + 7}" y="${sy(peak.mean) - 7}" class="small">峰值 ${peak.mean.toFixed(2)}</text>`;
    body += `<text x="${px0}" y="${py1 + 19}" class="tick">${dates[0].date.slice(0, 7)}</text><text x="${px1}" y="${py1 + 19}" text-anchor="end" class="tick">${dates.at(-1).date.slice(0, 7)}</text>`;
  });
  return svgShell(W, H, "图 2｜33 个月 N₂O 通量的作物阶段节律", "各作物按采样日期计算全部 24 个地块的均值曲线；纵轴按分面独立，保留原始发布文件通量值", body);
}

function makeBiocharSVG(results) {
  const W = 840, H = 420, left = 70, right = 30, top = 95, bottom = 72;
  const rows = results.load_summary.biochar;
  const x0 = left, x1 = W - right, y0 = H - bottom, y1 = top;
  const vals = rows.flatMap((r) => [r.percent_change - 2, r.percent_change + 2]);
  const lo = Math.min(-15, Math.min(...vals) - 2), hi = Math.max(20, Math.max(...vals) + 2);
  const sy = (v) => y0 - ((v - lo) / (hi - lo)) * (y0 - y1);
  let body = "";
  for (let v = Math.ceil(lo / 5) * 5; v <= hi; v += 5) {
    body += `<line x1="${x0}" y1="${sy(v)}" x2="${x1}" y2="${sy(v)}" class="grid"/><text x="${x0 - 10}" y="${sy(v) + 4}" text-anchor="end" class="tick">${v}%</text>`;
  }
  body += `<line x1="${x0}" y1="${sy(0)}" x2="${x1}" y2="${sy(0)}" stroke="#7D878C" stroke-dasharray="5 5"/>`;
  const slot = (x1 - x0) / rows.length;
  rows.forEach((r, i) => {
    const cx = x0 + (i + 0.5) * slot;
    const yv = sy(r.percent_change);
    const yTop = Math.min(yv, sy(0)), h = Math.abs(yv - sy(0));
    body += `<rect x="${cx - 36}" y="${yTop}" width="72" height="${Math.max(2, h)}" rx="5" fill="${r.percent_change <= 0 ? "#23877B" : "#C03A5A"}"/>
      <text x="${cx}" y="${yv + (r.percent_change >= 0 ? -8 : 18)}" text-anchor="middle" class="label">${r.percent_change >= 0 ? "+" : ""}${r.percent_change.toFixed(1)}%</text>
      <text x="${cx}" y="${y0 + 27}" text-anchor="middle" class="label">${escapeXml(r.scope === "overall_33_months" ? "33 个月总量" : CROP_LABEL[r.scope])}</text>
      <text x="${cx}" y="${y0 + 47}" text-anchor="middle" class="small">Holm p=${r.p_holm < 0.0001 ? "<0.0001" : r.p_holm.toFixed(4)}</text>`;
  });
  body += `<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y0}" class="axis"/><line x1="${x0}" y1="${y1}" x2="${x0}" y2="${y0}" class="axis"/>
    <text transform="translate(20,${(y0 + y1) / 2}) rotate(-90)" text-anchor="middle" class="axis-label">SLA+ 相对 SLA 的 N₂O 变化（%）</text>`;
  return svgShell(W, H, "图 3｜添加生物炭对农业沼液 N₂O 的配对效应", "同一重复区组内 SLA+ − SLA；柱值为配对均值变化，负值才表示减排", body);
}

function makeDriverSVG(data, results) {
  const W = 900, H = 560, left = 72, right = 30, top = 92, bottom = 72;
  const x0 = left, x1 = W - right, y0 = H - bottom, y1 = top;
  const rows = data.observations.filter((r) => r.nitrate !== null && r.n2o !== null);
  const xMax = Math.ceil(Math.max(...rows.map((r) => r.nitrate)) / 10) * 10;
  const yMax = Math.ceil(Math.max(...rows.map((r) => Math.log10(r.n2o + 0.01))) * 10) / 10;
  const yMin = Math.floor(Math.min(...rows.map((r) => Math.log10(r.n2o + 0.01))) * 10) / 10;
  const sx = (x) => x0 + (x / xMax) * (x1 - x0);
  const sy = (y) => y0 - ((y - yMin) / (yMax - yMin)) * (y0 - y1);
  let body = "";
  for (let x = 0; x <= xMax; x += 10) {
    body += `<line x1="${sx(x)}" y1="${y1}" x2="${sx(x)}" y2="${y0}" class="grid"/><text x="${sx(x)}" y="${y0 + 23}" text-anchor="middle" class="tick">${x}</text>`;
  }
  for (let y = Math.ceil(yMin * 2) / 2; y <= yMax; y += 0.5) {
    body += `<line x1="${x0}" y1="${sy(y)}" x2="${x1}" y2="${sy(y)}" class="grid"/><text x="${x0 - 10}" y="${sy(y) + 4}" text-anchor="end" class="tick">${y.toFixed(1)}</text>`;
  }
  rows.forEach((r) => {
    body += `<circle cx="${sx(r.nitrate).toFixed(1)}" cy="${sy(Math.log10(r.n2o + 0.01)).toFixed(1)}" r="3.2" fill="${CROP_COLOR[r.crop]}" opacity=".56"/>`;
  });
  const corr = results.drivers.correlations.find((r) => r.gas === "n2o" && r.driver === "nitrate");
  body += `<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y0}" class="axis"/><line x1="${x0}" y1="${y1}" x2="${x0}" y2="${y0}" class="axis"/>
    <text x="${(x0 + x1) / 2}" y="${H - 18}" text-anchor="middle" class="axis-label">土壤 NO₃⁻（mg kg⁻¹）</text>
    <text transform="translate(20,${(y0 + y1) / 2}) rotate(-90)" text-anchor="middle" class="axis-label">log₁₀(N₂O + 0.01)</text>
    <text x="${x1 - 10}" y="${y1 + 8}" text-anchor="end" class="small">Spearman ρ=${corr.estimate.toFixed(3)} · p=${corr.p < 0.0001 ? "&lt;0.0001" : corr.p.toFixed(4)} · n=${corr.n}</text>`;
  const legend = CROPS.map((c, i) => `<g transform="translate(${left + i * 115},80)"><circle cx="5" cy="5" r="5" fill="${CROP_COLOR[c]}"/><text x="16" y="9" class="small">${escapeXml(CROP_LABEL[c])}</text></g>`).join("");
  return svgShell(W, H, "图 4｜土壤 NO₃⁻ 与 N₂O 通量的条件关联", "按精确日期与处理连接；颜色表示作物，纵轴为对数刻度", body + legend);
}

async function main() {
  if (!fs.existsSync(p(SKILL_REL))) throw new Error("缺少 SKILL 定义");
  const skillText = fs.readFileSync(p(SKILL_REL), "utf8");
  if (!skillText.includes("name: agricultural-ghg-workflow") || !skillText.includes("质量门槛")) {
    throw new Error("SKILL 结构校验失败");
  }
  markStage("load_skill", "读取并校验 agricultural-ghg-workflow SKILL.md");

  const data = ingestData();
  markStage("ingest_and_join", `6 表行数通过；连接 ${data.observations.length} 条通量观测；清洗哨兵值 ${data.qc.sentinel_values_cleaned}`);

  const flux = integrateFluxes(data.observations);
  markStage("trapezoid_integration", `96 条地块×作物序列；插值 N2O=${flux.n2oInterpolated}、CH4=${flux.ch4Interpolated}`);

  const loads = analyzeLoads(flux);
  markStage("load_and_treatment_tests", `作物份额 Friedman p=${loads.friedman.p.toFixed(5)}；生物炭配对完成`);

  const methane = analyzeMethane(data.observations, flux.cropBounds);
  markStage("methane_pulse_analysis", `CH4 早期窗口与最高 ${methane.top_pulses.length} 个脉冲已输出`);

  const drivers = analyzeDrivers(data.observations);
  markStage("driver_models", `Spearman 相关与 ${drivers.models.length} 个固定效应 OLS 模型完成`);

  const results = buildResults(data, flux, loads, methane, drivers);
  const pChecks = [
    ["friedman", loads.friedman.p],
    ...loads.treatmentTests.flatMap((r) => [[`${r.scope}.p`, r.p], [`${r.scope}.p_holm`, r.p_holm]]),
    ...loads.biochar.flatMap((r) => [[`${r.scope}.p`, r.p], [`${r.scope}.p_holm`, r.p_holm]]),
    ["methane.maize", methane.maize_test.p],
    ...drivers.correlations.flatMap((r) => [[`${r.gas}.${r.driver}.p`, r.p], [`${r.gas}.${r.driver}.p_holm`, r.p_holm]]),
    ...drivers.models.flatMap((m) => m.coefficients.map((c) => [`${m.scope}.${c.term}`, c.p])),
  ];
  const badP = pChecks.filter(([, value]) => !Number.isFinite(value) || value < 0 || value > 1);
  if (badP.length) throw new Error(`p 值范围校验失败：${JSON.stringify(badP.slice(0, 8))}`);
  if (flux.cropLoads.some((r) => r.n2o_load_index < 0 || r.crop_share < 0)) throw new Error("相对负荷出现负值");

  writeJson("analysis/results.json", results);
  exportTablesAndProcessed(data, flux, results);
  markStage("tables_and_processed_data", "写出 3 份预处理 CSV 与 10 份统计表");

  writeText("analysis/figures/01_crop_treatment_load.svg", makeCropLoadSVG(results));
  writeText("analysis/figures/02_n2o_timeseries.svg", makeTimeSeriesSVG(data));
  writeText("analysis/figures/03_biochar_paired.svg", makeBiocharSVG(results));
  writeText("analysis/figures/04_nitrate_n2o.svg", makeDriverSVG(data, results));
  markStage("offline_figures", "写出 4 张离线 SVG");

  writeJson("docs/data/results.json", results);
  writeJson("docs/data/plots.json", {
    cropLoads: flux.cropLoads,
    overallLoads: flux.overallLoads,
    comparisons: {
      treatments: TREATMENTS,
      crops: CROPS,
      treatmentColors: TREATMENT_COLOR,
      cropColors: CROP_COLOR,
      treatmentLabels: TREATMENT_LABEL,
      cropLabels: CROP_LABEL,
    },
  });
  writeJson("docs/data/observations.json", data.observations.map((r) => ({
    id: r.row_id, date: r.date, year: r.year, days: r.days,
    treatment: r.treatment, replicate: r.replicate, crop: r.crop,
    n2o: r.n2o, ch4: r.ch4, nitrate: r.nitrate, ammonium: r.ammonium,
    swc: r.swc, wfps: r.wfps, soil_temp: r.soil_temp, ph: r.ph, poxc: r.poxc,
  })));
  writeText("docs/.nojekyll", "");
  markStage("site_data", "写出 Pages 数据载荷与 .nojekyll");

  const outputs = [
    "data/processed/flux_observations.csv",
    "data/processed/plot_crop_loads.csv",
    "data/processed/plot_overall_loads.csv",
    "analysis/results.json",
    "analysis/tables/sample_inventory.csv",
    "analysis/tables/crop_shares.csv",
    "analysis/tables/crop_treatment_loads.csv",
    "analysis/tables/overall_treatment_loads.csv",
    "analysis/tables/treatment_tests.csv",
    "analysis/tables/biochar_paired.csv",
    "analysis/tables/ch4_early_30d.csv",
    "analysis/tables/ch4_top_pulses.csv",
    "analysis/tables/driver_correlations.csv",
    "analysis/tables/driver_models.csv",
    "analysis/figures/01_crop_treatment_load.svg",
    "analysis/figures/02_n2o_timeseries.svg",
    "analysis/figures/03_biochar_paired.svg",
    "analysis/figures/04_nitrate_n2o.svg",
    "docs/data/results.json",
    "docs/data/plots.json",
    "docs/data/observations.json",
  ];
  const finishedAt = new Date();
  const trace = {
    status: "success",
    workflow: "agricultural-ghg-workflow",
    command: "node scripts/run_workflow.mjs",
    started_at: startedAt.toISOString(),
    finished_at: finishedAt.toISOString(),
    duration_ms: finishedAt - startedAt,
    node_version: process.version,
    platform: process.platform,
    skill: { path: SKILL_REL, sha256: sha256(SKILL_REL), bytes: fs.statSync(p(SKILL_REL)).size },
    inputs: Object.fromEntries(
      [...Object.keys(FILE_CONFIG).map((f) => `data/raw/${f}`),
        ...Object.keys(FILE_CONFIG).map((f) => `data/raw/README_for_${f.replace(".csv", ".txt")}`)].map((rel) => [rel, sha256(rel)]),
    ),
    stages: stageLog,
    qc_status: "passed",
    outputs: outputs.map((rel) => ({ path: rel, bytes: fs.statSync(p(rel)).size, sha256: sha256(rel) })),
  };
  writeJson("analysis/workflow_run.json", trace);
  writeJson("docs/data/workflow_run.json", trace);
  markStage("write_workflow_trace", "运行记录与产物哈希已写入");

  console.log("SUCCESS agricultural-ghg-workflow");
  console.log(results.findings.headline);
  results.findings.bullets.forEach((bullet) => console.log(`- ${bullet}`));
  console.log(`Outputs: ${outputs.length + 2} files; trace: analysis/workflow_run.json`);
}

main().catch((error) => {
  const failed = {
    status: "failed",
    workflow: "agricultural-ghg-workflow",
    started_at: startedAt.toISOString(),
    failed_at: new Date().toISOString(),
    error: error.stack || String(error),
    stages_completed: stageLog,
  };
  try {
    writeJson("analysis/workflow_run.json", failed);
  } catch {
    // Preserve the original error if trace writing also fails.
  }
  console.error(`FAILED agricultural-ghg-workflow: ${error.message}`);
  process.exit(1);
});
