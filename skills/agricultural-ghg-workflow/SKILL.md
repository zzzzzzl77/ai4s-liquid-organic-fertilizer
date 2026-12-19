---
name: agricultural-ghg-workflow
description: 对多作物田间试验的 N2O、CH4 通量及土壤无机氮、水分、温度、pH 和活性碳数据进行可复现的质量审计、周期积分、处理比较、生物炭配对检验、时间脉冲识别与环境驱动建模。用于范围受控复现 Efosa et al. (2023) 的液体有机肥温室气体研究。
compatibility: Node.js 18+；无第三方依赖
metadata:
  version: "1.0.0"
  domain: "农业生态学 / 温室气体核算"
  input-license: "CC-BY-4.0"
---

# 液体有机肥田间温室气体分析工作流

## 1. 科研目标

将 Efosa et al. (2023) 的 33 个月多作物田间试验公开表转化为可审计的温室气体比较结果，回答：

1. N₂O 排放在玉米、冬小麦、冬大麦和牧草四个轮作阶段如何分配？
2. 牛粪浆（SLU）、农业沼液（SLA）、沼液加生物炭（SLA+）、非农业沼液（LID）与矿质肥（MIN）、未施肥对照（NON）之间，累计 N₂O 负荷是否一致？
3. 向农业沼液添加生物炭是否降低 N₂O，是否产生短期 CH₄ 脉冲？
4. 土壤 NO₃⁻、NH₄⁺、WFPS、温度、pH 和 POXC 与通量有何条件关联？

本研究是范围受控复现：不使用作物产量和补充实验表计算论文的产量尺度排放或完整线性混合模型。

## 2. 输入数据规范

读取 Zenodo `10.5281/zenodo.7633755` 的 6 份 CSV 及 README：

- `data_ghg.csv`：预期 2,784 行；字段 Date, Days, Treatment, Replicate, Crop, Nitrous_oxide, Methane。
- `data_nmin.csv`：预期 1,920 行；土壤 Nitrate、Ammonium。
- `data_soil_water.csv`：预期 1,915 行；SWC、WFPS。
- `data_soil_temp.csv`：预期 123 行；Soil_temp。
- `data_ph.csv`：预期 240 行；pH。
- `data_poxc.csv`：预期 264 行；POXC。

统一规则：

- 处理名：`NON, MIN, SLU, SLA, SLA+, LID`；将 `SLAbiochar` 映射为 `SLA+`。
- 作物名：`maize, wheat, barley, grass`。
- 空字符串与 `NA` 一律为缺失，不得填 0。
- `data_soil_water.csv` 中 SWC = WFPS = 1000 视为仪器哨兵值，转换为缺失并单独计数。
- WFPS 物理上不得超过 100%；公开表中 5 条 101.0–110.3% 的越界记录转换为缺失并单独计数。
- 必须记录 12 个输入文件的 SHA-256。

## 3. 固定工作流

### 3.1 接入与质量门槛

1. 校验所有文件存在、必需列、预期行数、处理集合、重复主键与数值范围。
2. 主键：GHG/Nmin/土壤水/pH/POXC 为 `Date × Treatment × Replicate`；土壤温度为 `Date`。
3. 范围：N₂O ≥ 0 且 ≤ 100；CH₄ ≥ 0 且 ≤ 10；NO₃⁻/NH₄⁺ 0–150 mg kg⁻¹；WFPS 0–100%；温度 −20–40 °C；pH 4–8；POXC 100–700 mg kg⁻¹；SWC > 0 且 ≤ 100（1000 哨兵除外）。
4. 硬性失败：文件/列缺失、行数不符、重复主键、负气体通量、清洗后仍越界。

### 3.2 通量周期积分

1. 按 `Treatment × Replicate × Crop` 建立 96 条时间序列，并按 `Days` 排序。
2. 对序列内缺失通量用前后观测线性插值；端点缺失沿用最近观测。
3. 用梯形法积分：`Σ ΔDays × 24 × (flux_i + flux_i−1)/2`。
4. 将四个作物阶段的积分相加，得到每个 `Treatment × Replicate` 的 33 个月总量。
5. 原始通量数值的绝对尺度与单位说明存在审计疑点，因此累计比较采用无量纲相对负荷指数：
   `相对负荷指数 = 某地块累计积分 / 未施肥对照平均累计积分 × 100`。
6. 作物贡献份额为各作物积分占同一地块总积分的比例；该指标不受通量尺度影响。

### 3.3 作物阶段与处理比较

1. 报告每个作物阶段的处理均值、标准差、95% CI 和相对负荷指数。
2. 以 Friedman 检验比较 24 个地块在 4 个作物阶段的 N₂O 负荷，报告 Kendall's W。
3. 在每个作物阶段和 33 个月总量上，以 Kruskal–Wallis 检验比较 6 个处理，并做域内 Holm 校正。
4. 报告效应量 η²_H；显著性必须与相对幅度和不确定性一起解释。

### 3.4 生物炭配对分析

对 SLA+ 与 SLA 在同一重复区组内求配对差：

1. 分别计算 maize、wheat、barley、grass 和 33 个月总量；
2. 报告绝对差、百分比变化、95% CI、配对 t 检验与 Hedges' g；
3. 5 项检验内做 Holm 校正；
4. 百分比变化为 `(SLA+ / SLA − 1) × 100%`。

### 3.5 短时 CH₄ 脉冲

1. 以每个作物最早采样日为起点，统计前 30 天各处理 CH₄ 通量的均值、最大值、非零比例；
2. 输出全试验最高 CH₄ 单次观测与原表元数据；
3. 对玉米前 30 天处理均值做 Kruskal–Wallis 检验。
4. 由于发布表不含负通量，本工作流只分析正向脉冲，不重建论文中的净 CH₄ 吸收。

### 3.6 土壤环境驱动

1. 以 `Date × Treatment × Replicate` 精确连接 Nmin、土壤水、pH、POXC；土壤温度按 Date 连接。
2. 对 N₂O、CH₄ 分别与环境变量计算逐变量 Spearman ρ、双侧 p 与实际 n。
3. 对 `log(N₂O + 0.01)` 做固定效应 OLS：预测变量为 WFPS、Soil_temp、Nitrate、Ammonium。另分作物各拟合一次。
4. 报告 `exp(β)`、95% CI、t、p、n、R² 与调整 R²。
5. 明确该模型忽略随机区组和时间自相关，只是对论文混合效应模型的方向性、范围受控复核，不写成因果效应。

## 4. 绘图规范

固定处理配色：

- NON `#7D878C`
- MIN `#2B6F9F`
- SLU `#B87333`
- SLA `#6556A6`
- SLA+ `#C03A5A`
- LID `#23877B`

固定作物配色：

- maize `#D5A03D`
- wheat `#9B6B43`
- barley `#5F7A4E`
- grass `#2D8B78`

生成：

1. 交互式多作物 N₂O 时间序列；
2. 处理 × 作物相对负荷分组图；
3. 生物炭配对效应图；
4. 环境变量—N₂O 交互散点图和固定效应系数表；
5. 4 张离线 SVG。

不得只靠颜色编码；坐标轴必须含变量、单位或“相对指数”定义；散点与柱形悬停显示 n、均值、不确定性。网页在 360 px 与 1440 px 宽度均不得造成页面级横向溢出。

## 5. 质量门槛

- 六表行数分别为 2784、1920、1915、123、240、264；
- 重复主键 = 0；负气体通量 = 0；清洗后非法值 = 0；
- 哨兵值清洗数 = 8；
- WFPS > 100% 清洗数 = 5；
- 96 条 `Treatment × Replicate × Crop` 序列完整；
- N₂O 通量积分序列允许插值缺失 7 项；CH₄ 允许插值缺失 6 项；
- 全部 p ∈ [0,1]，95% CI 下界 ≤ 上界，相对负荷非负；
- 网页无外链脚本、字体或数据请求；
- 结果必须写明论文来源、Zenodo DOI、许可证、相对尺度原因与模型边界。

## 6. 必须输出

- `data/processed/flux_observations.csv`
- `data/processed/plot_crop_loads.csv`
- `data/processed/plot_overall_loads.csv`
- `analysis/results.json`
- `analysis/workflow_run.json`
- `analysis/tables/*.csv`
- `analysis/figures/*.svg`
- `docs/data/results.json`、`docs/data/plots.json`、`docs/data/observations.json`、`docs/data/workflow_run.json`

## 7. 解释规则

- 作物贡献份额和处理相对负荷不受原始通量尺度影响，是主结论。
- 论文报告的绝对 kg N₂O-N ha⁻¹ crop⁻¹ 仅作为外部基准比较；不得为贴合论文而擅自乘以经验尺度因子。
- 固定效应 OLS 与论文含随机区组、时间相关的混合模型不等价。
- 原始表不含负 CH₄ 通量，不能从该表重建净 CH₄ 吸收。
- 区分统计关联、处理效应范围与机制解释，不把横断面相关写成确定因果。

## 8. 复现命令

```bash
node scripts/run_workflow.mjs
node scripts/verify_outputs.mjs
node scripts/preview.mjs
```
