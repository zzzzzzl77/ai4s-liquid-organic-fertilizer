# 液体有机肥的温室气体账单

> AI4S 工作流与数据分析项目 · 对 Efosa et al. (2023) 33 个月多作物田间试验的范围受控再分析

[在线交互报告](https://zzzzzzl77.github.io/ai4s-liquid-organic-fertilizer/) ·
[自定义 SKILL](skills/agricultural-ghg-workflow/SKILL.md) ·
[完整结果](analysis/results.json) ·
[工作流调用记录](analysis/workflow_run.json)

本项目围绕一个真实农业生态问题：牛粪浆、农业沼液、沼液加生物炭、非农业沼液和矿质肥，在 33 个月、四个作物阶段中的 N₂O 与 CH₄ 排放格局是否不同？添加低剂量生物炭能否减少 N₂O，又是否带来 CH₄ 脉冲？

分析流程先沉淀为可复用的自定义 SKILL，再由无第三方依赖的 Node.js 流水线真实调用。流水线从 Zenodo 的 6 份 CSV 与 6 份 README 出发，重建预处理数据、统计表、离线 SVG 和 GitHub Pages 交互网页，并记录全部输入、SKILL 和输出哈希。

## 核心结果

| 问题 | 结果 |
|---|---|
| N₂O 主要发生在哪个作物阶段？ | 24 个地块平均，玉米阶段贡献 **67.8%**，牧草 23.4%，冬小麦 6.7%，冬大麦 2.2%。Friedman Q = 72.00，p < 0.0001，Kendall’s W = 1.00。 |
| 液体有机肥是否形成一致的高排放格局？ | 33 个月相对负荷指数（NON = 100）：MIN 119、SLU 121、SLA 130、SLA+ 137、LID 102。排序方向与论文 Table 3 的 CO₂-eq 相对格局接近，处理差异在 Holm 校正后均不显著。 |
| 生物炭降低 N₂O 了吗？ | SLA+ 相对 SLA 的 33 个月配对变化为 **+6.0%**，95% CI −76.4～+91.9 指数点，Holm p = 1.000；没有减排证据。 |
| 生物炭是否带来 CH₄ 风险？ | 玉米前 30 天，SLA+ 正向 CH₄ 通量均值 0.0177、单次最大 0.540，远高于 SLA 的 0.0001；处理间 Kruskal–Wallis p = 0.0043。 |
| 哪些土壤条件与 N₂O 相关？ | 控制四个变量后的固定效应 OLS（n = 1584，R² = 0.469）中，WFPS、土壤温度、NO₃⁻、NH₄⁺ 的方向均为正且 p < 0.001。未调整 Spearman 相关因作物/季节组成不同而并非全部同向。 |

交互结果请打开 [`docs/index.html`](docs/index.html)。

## 文献与开放数据

- **研究论文**：Efosa N, Krause H-M, Hüppi R, Krauss M, Vaucher N, Zourek F, Mayer J, Six J, Bünemann EK (2023). *Emissions of nitrous oxide and methane after field application of liquid organic fertilizers and biochar.* Agriculture, Ecosystems & Environment 356:108642. <https://doi.org/10.1016/j.agee.2023.108642>
- **开放数据**：Zenodo record 7633755，6 份 CSV + 6 份 README，CC-BY-4.0。 <https://doi.org/10.5281/zenodo.7633755>
- **试验设计**：瑞士有机农田 33 个月；4 个重复区组；处理为 NON（未施肥）、MIN（矿质肥）、SLU（牛粪浆）、SLA（农业沼液）、SLA+（农业沼液 + 约 2 t ha⁻¹ yr⁻¹ 生物炭）、LID（非农业沼液）；作物依次为青贮玉米、冬小麦、冬大麦和牧草。

## 数据审计与尺度决策

公开数据本身包含三处需要在分析前处理的问题：

1. `data_soil_water.csv` 有 8 行 SWC = WFPS = 1000，属于哨兵值，转为缺失。
2. 同一表有 5 条 WFPS 为 101.0–110.3%，物理上不可能，转为缺失并计数。
3. `README_for_data_ghg.txt` 将 N₂O 通量标为 µg N₂O-N m⁻² h⁻¹，但公开表最大值为 9.396，而论文图 2 报告的峰值约为 4,000 µg；原始发布包没有给出统一的绝对量换算说明。

为避免为了“贴合论文”而擅自乘经验系数，项目主比较统一使用三个不受通量尺度影响的量：

- 作物贡献份额；
- 相对负荷指数（未施肥对照 33 个月平均总积分 = 100）；
- 同重复区组的 SLA+ / SLA 配对变化。

论文的 0.03–3.9 kg N₂O-N ha⁻¹ crop⁻¹ 与年度 t CO₂-eq 仅作为外部基准列在报告中。这样既保留了处理格局的可比性，也不会伪装绝对单位精度。

## 自建 SKILL

[`skills/agricultural-ghg-workflow/SKILL.md`](skills/agricultural-ghg-workflow/SKILL.md) 规定了：

1. 科研问题与范围边界；
2. 6 份输入表的行数、主键、字段、合法范围和哨兵值规则；
3. 96 条地块时序的缺失插值与梯形积分；
4. Friedman、Kruskal–Wallis、配对 t、Spearman、Holm 与固定效应 OLS；
5. 固定配色、图表可访问性与移动端规范；
6. 质量门槛、必须输出和解释规则；
7. 一条命令重建全部结果。

[`scripts/run_workflow.mjs`](scripts/run_workflow.mjs) 首先读取并校验 SKILL.md，再按其中的规则执行。每次运行写出 [`analysis/workflow_run.json`](analysis/workflow_run.json)，包含 12 个输入文件、SKILL 和每个产物的 SHA-256，以及各阶段耗时和状态。

## 工作流

```mermaid
flowchart LR
    A[读取并校验 SKILL] --> B[6 表接入与清洗]
    B --> C[精确日期/处理/区组连接]
    C --> D[96 条时序梯形积分]
    D --> E[作物份额与相对负荷]
    E --> F[生物炭配对与 CH4 脉冲]
    F --> G[土壤相关与固定效应 OLS]
    G --> H[JSON / CSV / SVG / Pages]
```

## 仓库结构

```text
skills/agricultural-ghg-workflow/SKILL.md  自定义科研分析技能
data/raw/                                   6 CSV + 6 README 原始文件
data/processed/                             通量观测与地块积分表
scripts/run_workflow.mjs                    工作流编排与领域分析
scripts/lib.mjs                             统计、积分与矩阵算法
scripts/verify_outputs.mjs                  质量门槛与站点资源检查
scripts/preview.mjs                         本地静态预览服务器
analysis/results.json                       完整机器可读结果
analysis/workflow_run.json                  可追溯运行记录
analysis/tables/                            10 份统计表
analysis/figures/                           4 张离线 SVG
docs/                                       GitHub Pages 交互网站
```

## 复现

要求 Node.js 18 或更高版本，无第三方包。

```bash
node scripts/run_workflow.mjs
node scripts/verify_outputs.mjs
node scripts/preview.mjs
```

最后一条命令启动 `http://127.0.0.1:4173`。工作流会校验六表行数、主键、越界值、积分序列和 p 值范围；任一硬性门槛失败即返回非零退出码。

## 方法摘要

- **时间积分**：96 条 `Treatment × Replicate × Crop` 序列按 `Days` 排序；N₂O 7 个、CH₄ 6 个缺失通量先线性插值，再按 `Σ ΔDays × 24 × 平均通量` 做梯形积分。
- **作物阶段**：每块地四阶段之和为 33 个月总量；Friedman 检验比较 24 个地块的四个阶段，Kendall’s W 报告排序一致性。
- **处理比较**：各作物及 33 个月总量的 Kruskal–Wallis；5 次检验内 Holm 校正。
- **生物炭配对**：4 个重复区组内计算 SLA+ 与 SLA 的差；配对 t、95% CI、Hedges’ g 与 5 项 Holm 校正。
- **CH₄ 脉冲**：各作物最早采样日起 30 天内各处理均值、最大值、非零比例；输出全试验最高 15 个单次观测；玉米处理均值做 Kruskal–Wallis。
- **土壤驱动**：按 `Date × Treatment × Replicate` 精确连接，温度按 Date 连接；Spearman 相关与 `log(N₂O + 0.01)` 固定效应 OLS。模型不包含论文混合模型中的重复区组随机效应和时间相关结构，因此只用于方向和显著性模式复核。

## 解释边界

- 公开表不含负 CH₄ 通量，无法重建论文中的地表净 CH₄ 吸收。
- 公开核心通量表不含作物生物量或产量，因此未计算产量尺度排放或论文的全部 EF。
- 固定效应 OLS 忽略时间自相关与重复测量结构，系数不应被解释为精确因果效应。
- 低剂量生物炭的“无显著 N₂O 减排”不等于任何土壤、气候和剂量下都无效。
- 通量和环境变量共同受轮作、季节、降水与田间管理影响，相关结果需结合试验设计解读。

## 许可

- 分析代码与网页：MIT，见 [LICENSE](LICENSE)。
- 田间试验数据：CC-BY-4.0，署名归原始数据作者；引用见 [CITATION.cff](CITATION.cff)。
