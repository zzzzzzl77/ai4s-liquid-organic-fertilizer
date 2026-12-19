#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(root, rel));
const checks = [];
function check(name, condition, detail = "") {
  checks.push(name);
  if (!condition) throw new Error(`${name}${detail ? `: ${detail}` : ""}`);
}

const skill = read("skills/agricultural-ghg-workflow/SKILL.md");
for (const phrase of ["科研目标", "输入数据规范", "固定工作流", "绘图规范", "质量门槛", "必须输出", "解释规则"]) {
  check(`SKILL 包含“${phrase}”`, skill.includes(phrase));
}

const results = JSON.parse(read("analysis/results.json"));
const siteResults = JSON.parse(read("docs/data/results.json"));
const trace = JSON.parse(read("analysis/workflow_run.json"));
const siteTrace = JSON.parse(read("docs/data/workflow_run.json"));
const plots = JSON.parse(read("docs/data/plots.json"));
const observations = JSON.parse(read("docs/data/observations.json"));

check("六表行数正确", JSON.stringify(results.qc.table_rows) === JSON.stringify({
  "data_ghg.csv": 2784, "data_nmin.csv": 1920, "data_soil_water.csv": 1915,
  "data_soil_temp.csv": 123, "data_ph.csv": 240, "data_poxc.csv": 264,
}));
check("重复主键为 0", results.qc.duplicate_keys === 0);
check("哨兵值清洗 8 条", results.qc.sentinel_values_cleaned === 8);
check("WFPS 越界清洗 5 条", results.qc.wfps_over_100_cleaned === 5);
check("清洗后非法值为 0", results.qc.invalid_values_after_cleaning === 0);
check("气体负通量为 0", results.qc.negative_gas_fluxes === 0);
check("地块×作物序列 96 条", results.integration.plot_crop_series === 96 && plots.cropLoads.length === 96);
check("33 个月地块序列 24 条", plots.overallLoads.length === 24);
check("网页观测记录 2784 条", observations.length === 2784);
check("N₂O 插值缺失 7 条", results.integration.n2o_interpolated_missing === 7);
check("CH₄ 插值缺失 6 条", results.integration.ch4_interpolated_missing === 6);
check("结果 JSON 一致", JSON.stringify(results) === JSON.stringify(siteResults));
check("运行记录一致", JSON.stringify(trace) === JSON.stringify(siteTrace));
check("运行状态 success", trace.status === "success" && trace.qc_status === "passed");

const allP = [
  results.load_summary.friedman.p,
  ...results.load_summary.treatmentTests.flatMap((r) => [r.p, r.p_holm]),
  ...results.load_summary.biochar.flatMap((r) => [r.p, r.p_holm]),
  results.methane_pulses.maize_test.p,
  ...results.drivers.correlations.flatMap((r) => [r.p, r.p_holm]),
  ...results.drivers.models.flatMap((m) => m.coefficients.map((c) => c.p)),
];
check("全部 p 值位于 [0,1]", allP.every((p) => Number.isFinite(p) && p >= 0 && p <= 1));
check("相对负荷非负", plots.cropLoads.every((r) => r.n2o_load_index >= 0 && r.crop_share >= 0));
check("玉米份额约 67.8%", Math.abs(results.load_summary.cropSummary.find((r) => r.crop === "maize").mean - 0.678) < 0.002);
check("生物炭总体配对 Holms p = 1", results.load_summary.biochar.find((r) => r.scope === "overall_33_months").p_holm === 1);
check("SLA+ 玉米存在 CH₄ 脉冲", results.methane_pulses.early.find((r) => r.crop === "maize" && r.treatment === "SLA+").max_flux > 0.5);

const expected = [
  "docs/index.html", "docs/styles.css", "docs/app.js", "docs/.nojekyll",
  "docs/data/results.json", "docs/data/plots.json", "docs/data/observations.json", "docs/data/workflow_run.json",
  "data/processed/flux_observations.csv", "data/processed/plot_crop_loads.csv", "data/processed/plot_overall_loads.csv",
  "analysis/results.json", "analysis/workflow_run.json",
  "analysis/figures/01_crop_treatment_load.svg", "analysis/figures/02_n2o_timeseries.svg",
  "analysis/figures/03_biochar_paired.svg", "analysis/figures/04_nitrate_n2o.svg",
  "analysis/tables/sample_inventory.csv", "analysis/tables/crop_shares.csv",
  "analysis/tables/crop_treatment_loads.csv", "analysis/tables/overall_treatment_loads.csv",
  "analysis/tables/treatment_tests.csv", "analysis/tables/biochar_paired.csv",
  "analysis/tables/ch4_early_30d.csv", "analysis/tables/ch4_top_pulses.csv",
  "analysis/tables/driver_correlations.csv", "analysis/tables/driver_models.csv",
];
expected.forEach((rel) => check(`产物存在：${rel}`, exists(rel)));
expected.filter((r) => r.endsWith(".svg")).forEach((rel) => {
  const svg = read(rel);
  check(`SVG 完整：${rel}`, svg.includes("<svg") && svg.includes("</svg>"));
});

const html = read("docs/index.html");
check("无外链脚本", !/<script[^>]+src=["']https?:\/\//i.test(html));
check("无外链样式", !/<link[^>]+href=["']https?:\/\//i.test(html));
for (const match of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
  const target = match[1];
  if (target.startsWith("data:") || target.startsWith("#") || target.startsWith("http")) continue;
  check(`本地资源存在：${target}`, exists(path.join("docs", target)));
}

console.log(`PASS ${checks.length} checks`);
checks.forEach((name) => console.log(`- ${name}`));
