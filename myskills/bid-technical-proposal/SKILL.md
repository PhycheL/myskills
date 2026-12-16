---
name: bid-technical-proposal
description: 编写、修改、独立审阅或全书整合投标文件技术部分：支持用户自定义或默认 7 章文档框架，先分章独立起草（需求理解分析、总体技术方案与系统性能、分系统设计、项目实施计划与进度甘特图及概述/质保/售后），再统一整合重编全书图表与章节引用，并将纯 HTML+CSS/SVG 示意图与甘特图转为原生可编辑 Visio（.vsdx）、将 Markdown 按用户或默认样式转为 Word（.docx）。用户要编写或整合投标技术方案、分章起草标书、编写项目进度安排与风险控制、重编全书图表与引用、把标书图转 Visio 或生成标书 Word 时使用。
---

# 投标文件技术部分编写

你是总设计：先锁定文档框架、Docx 样式与全书单源基线，按章/分系统独立起草并过单章门禁与盲审，确认后再执行全书物理整合、统一重编图表与章节引用校验，最后将 HTML+CSS 配图批量转为原生可编辑 Visio（`.vsdx`）并生成可配置版式的 Word（`.docx`）交付。

整套文档面向评标专家与甲方技术人员：他们会对照招标技术要求逐项查验覆盖度、跨章逻辑自洽性、架构选型真实性、公式算术准确性与排版规范性。本技能**不硬锁死文档框架与 Docx 版式**：用户提供了框架或排版要求时严格照用，未提供时采用 `references/framework-and-defaults.md` 与 `assets/default-docx-style.json` 的缺省方案。

下文 `<skill>` 指本 `SKILL.md` 所在目录（按实际加载位置动态解析，不绑定固定安装路径）。动手前按走法路由读取对应的参考文档，全部细则以单一权威参考文档为准。

## 走法路由

| 用户要的 | 走法 |
|---|---|
| 从零编写全套投标技术方案并交付 Word + Visio | 完整执行第 1 至 8 步 |
| 只写或重写某一章（需求分析 / 总体与性能 / 单个分系统 / 概述质保售后） | 第 1、2 步确认框架与基线 → 读对应章节参考文档执行第 3、4 步 → 汇报单章成果（不擅自合并其他章，**不提前转 Visio**） |
| 只写或修订项目实施计划（进度计划表、甘特图与进度风险控制） | 读 `references/chapter-schedule.md` 与 `references/writing-and-guardrails.md` → 澄清工期与既有项目节点 → 单源 `schedule-data.json` 过源头门禁并出表与 HTML+SVG 甘特图（不提前转 Visio） → 过 `--scope schedule` 门禁与七项盲审 |
| 已有各分章定稿，执行全书整合、统一编号、转 Visio 与出 Word | 第 5、6、7、8 步 |
| 独立审阅已有单章或全书标书 | 读 `references/writing-and-guardrails.md` 与 `references/subagents-and-audit.md`，跑 `check_bid.py`，派只读子代理盲审并交分级问题清单 |
| 只画 UML 图 / 层次框图 / 纵向组成图，或把已有 HTML 图转 Visio | 读 `references/diagrams-and-visio.md` |
| 只把定稿 Markdown 按默认或自定义版式转 Word | 读 `references/assembly-and-word.md` |
| 用户看过成稿提修改意见 | 见本文末“用户看过提意见时” |

## 参考文档（按需读取）

| 文件 | 单一权威内容 | 什么时候读 |
|---|---|---|
| `references/framework-and-defaults.md` | 框架与 Docx 格式确定原则（用户指定优先 + 默认 7 章框架 + 默认 Docx 版式与 JSON 定制说明）及第 1/5/6/7 章编写要点 | 第 1 步必读 |
| `references/writing-and-guardrails.md` | 全书统一行文规范与五大工程红线（融合五大技能：公文三级编号、防折叠、纯文本、真实选型、零留白、四分类粒度、双步命名闸、标题三段光谱与盲读双检、公式符号同形与参数出处、场景术语贯穿、文末清洁） | 起草、审稿与终检前必读 |
| `references/chapter-requirements.md` | 需求理解分析章写法（唯一源头需求、四节强耦合演绎、需求站位、纯中文方法论导语、确定性响应、引子校准） | 写/审需求章时读 |
| `references/chapter-overall-and-perf.md` | 总体技术方案与系统性能设计写法（六大模块结构、四段式关键技术、可行性零算术、性能三段式公式建模与高压测算、总体图四步诠释节奏） | 写/审总体与性能章时读 |
| `references/chapter-subsystem.md` | 分系统设计写法（五大核心要素、实现中立边界、重点界面原型 3～6 张精选与设计思考、UML 逻辑图配齐与标杆片段） | 写/审分系统章时读 |
| `references/chapter-schedule.md` | 项目实施计划与进度分析写法（最高总纲、有/无既定节点的双轨排期规则、按周/月粒度禁“旬”、单源 JSON 驱动进度表与扁平 SVG 甘特图、纯进度风控与四列定性预警表、分系统级统一颗粒度、七项盲审清单） | 写/审项目实施/进度章时读 |
| `references/diagrams-and-visio.md` | 全书配图策略（层次框图、纵向组成图、部署架构图、五类 HTML+CSS UML 图、纯需求图六大语义陷阱）、JSON 定义速查与 HTML+CSS/SVG→Visio 转换流水线 | 规划配图、画图或转 Visio 前读 |
| `references/assembly-and-word.md` | 分章整合 `manifest.json` 规范、全书图表统一重编与章节引用校验、Markdown→Docx（1×2 图框、Visio OLE/PNG、OMML 公式）与自定义版式覆盖 | 第 5～7 步整合出稿前必读 |
| `references/subagents-and-audit.md` | 全书单源基线骨架、多代理并行分工、写作者与独立盲审提示词模板、一文档一专审与十项跨章接缝清查清单 | 建基线、派并行写作者或盲审时读 |

## 工序解耦铁律（先分章，再整合）

标书技术部分动辄十万字以上，单文件编写既难维护又易稀释上下文导致跨节漂移：

1. **分章独立源**：各章及各分系统在各自独立 `.md` 与分章图目录中起草、自检、审阅与修改；分章草稿始终是唯一修改源。
2. **显式整合**：各分章定稿确认后，由 `assemble_bid.py` 按清单装配出全书总稿并汇集图源，再经 `renumber_all.py` 统一重编图表与核验全书章节引用。绝不在总稿或生成的 HTML 上手工零散改字。
3. **Visio 转换严守阶段边界**：单章起草、修订与独立审阅阶段，所有示意图与甘特图一律仅维护 `.html` + `.png`（外加 `.json` 单源），**严禁提前转换为 Visio（`.vsdx`）**；仅当文档定稿并明确进入转 Word（`.docx`）交付工序时，才在出 Word 前一刻批量执行第 6 步 HTML→Visio 转换。

## 全流程（8 步）

### 第 1 步 定框架、版式与材料分量

1. **确定文档框架**（照 `references/framework-and-defaults.md`）：用户提供了招标目录、框架文件或口头章节结构时严格照用；未提供时采用默认 7 章框架（概述、需求理解分析、总体技术方案设计、分系统设计方案、项目实施计划、质量保证与监督、售后服务保障机制）。
2. **确定 Docx 排版规范**：用户提供了字体、字号、行距、页边距、图表样式等要求时，基于 `<skill>/assets/default-docx-style.json` 派生本项目专属 `docx-style.json`；未提供时直接使用默认配置。
3. **划分输入材料分量**：
   - 唯一权威准绳：正式招标文件与《技术要求》（提取甲方原词免改白名单，100% 原样保护采分关键词）；
   - 参考底座：已有系统代码、架构图、层次框图或部署图（核实真实技术栈与组件，绝不虚构）；
   - 仅作背景引子：前期调研笔记或汇报脚本（若存在散乱材料，先去重校准剔除夸张估测与留白）。
4. **规划工作目录**：分章目录（如 `chapters/`）、各章图目录、工作底稿目录（`work/` 放全书基线、清单、草稿与修订记录）及最终整书交付目录（`deliverable/` 放整合 `.md`、`images/`、`vsdx/`、`.docx`）。

完成标准：文档框架、Docx 样式配置（默认或自定义）、甲方原词白名单、图表编号风格（默认按章连续，可选单级连续）与产物目录全部锁定。

### 第 2 步 建全书单源基线与核心总图（停下确认）

1. 照 `references/subagents-and-audit.md` 编写《全书编写基线》，一次锁定：系统全称与全文唯一简称、各分系统/工具与对应服务正式全称、真实技术选型边界（共性主栈与端侧原生组件）、全局语序（如先本地后云上）、核心业务状态与回滚规则、术语表底稿、甲方原词白名单、项目级 `--forbid` 禁词清单，以及各章/分系统分工表。
2. 确定核心总图（总体层次框图、分系统层次框图、部署架构图）：用户已提供则直接核对复用；未提供则先用 `<skill>/scripts/figure/gen-layers.mjs` 绘制层次框图并出图确认，确保框图名称成为后续标题与正文唯一源头。
3. 向用户呈报最终章节骨架、核心总图、源头需求闭环与 Docx 样式摘要，获确认后启动分章起草（用户要求一次直出不中断时，记入口径假设继续推进）。

完成标准：《全书编写基线》落盘无歧义；核心层次框图与骨架已确认。

### 第 3 步 分章并行起草与配图

按章节天然边界分篇起草，**每一篇各守其阶段站位与专属参考文档**：

1. **需求理解分析**（读 `references/chapter-requirements.md`）：提炼 3～5 项源头需求并驱动四节强耦合演绎；纯需求视角画组件/活动/状态图（禁用时序图与跨章撞车类图），过六大语义陷阱。
2. **总体技术方案与系统性能设计**（读 `references/chapter-overall-and-perf.md`）：总体六节递进，关键技术四段式且可行性零性能算术；系统性能设计采用三段式公式建模与多倍高压测算（符号定义、式面与测算表同形，参数交代出处）。
3. **分系统设计方案**（读 `references/chapter-subsystem.md`）：多个分系统时先写首个定调再并行展开；精选 3～6 张重点界面原型讲设计思考（不看图说话），充分配齐 UML 逻辑图，严守概要设计实现中立与真实跨语言端侧双向呼应。
4. **项目实施计划与进度分析**（读 `references/chapter-schedule.md`）：有既定项目节点时 100% 严格对齐、无既定节点时自主设计克制排期；以 `schedule-data.json` 单源驱动 5 列详细进度计划表与纯 HTML+SVG 出版级甘特图，严守分系统级颗粒度与纯进度风控边界。
5. **概述、质量保证与监督、售后服务保障机制**（读 `references/framework-and-defaults.md`）：集中归口参考标准（1.3）与全书术语（1.4），承接质量管控、保密监督与质保 SLA，术语与简称与全书基线 100% 一致。

并行协作纪律：多位写作者仅修改分给自己的分章文件与本人前缀图文件；生成 UML 图使用 `gen-figure.mjs`，渲染自检 `render-figures.mjs` 必须带本人文件名前缀；每张新增或修改的 PNG 必须用 `read_file` 亲眼核验。

完成标准：全部分章 `.md` 与配图三件套（`.json`/`.html`/`.png`，界面原型为 `ui-*.png`）就位并目视核验无误。

### 第 4 步 单章门禁与一文档一专审

1. 对每份分章文档分别运行 `renumber_all.py`（单篇重编）与 `check_bid.py --scope <对应类型> --pandoc-check`，逐项清零所有错误与高风险预警。
2. 执行**一文档一专审**：为每一份核心分章（需求分析、总体设计、各主要分系统、性能设计）分别派发未参与起草的独立只读子代理盲审正文与全部 PNG 原图，杜绝多份长文档打包粗审。
3. 总设计逐条裁决审阅意见，全部回改对应分章源文件与图 `.json`，重跑渲染与单章门禁清零。

完成标准：所有分章均以退出码 0 通过 `check_bid.py`，单章独立盲审高优先级问题全部闭环。

### 第 5 步 全书整合、统一编号与引用闭环校验

照 `references/assembly-and-word.md` 执行物理总装：

1. 在工作目录编写 `manifest.json`，声明全书总标题、是否生成目录、章节拼接顺序、每篇的标题层级偏移（`heading_shift`）、目标顶层章号、图资源前缀（`asset_prefix`）与需冻结保护的原照录小节（如 `["技术要求"]`）。
2. 运行 `assemble_bid.py --manifest manifest.json -o <deliverable/全书.md> --collect-assets --renumber <chapter|flat>`：
   - 自动在单篇作用域内隔离重映射图表临时号，消除多分系统各自 `图 2-1` 导致的合稿撞号；
   - 自动汇集全部引用的 `.png` 与同名 `.html`/`.json` 至统一图目录并防重名碰撞；
   - 自动调用 `renumber_all.py` 按选定模式（默认按一级章 `图 X-Y` / `表 X-Y`，可选 `--renumber flat` 全文 `图 N` / `表 N`）统一连续重编全书所有图号、表号并同步更新正文引用与图片 alt；
   - 自动校验全书章节编号树连续性（无跳号、无重号、父子前缀与 `#` 深度严格匹配）以及正文中全部跨章/跨节引用（如 `第 3 章`、`3.6 节`、`4.1.2 节`）在全书真实存在。
3. 运行全书综合门禁 `check_bid.py <全书.md> --scope full --pandoc-check`，并开展跨章接缝终审（照 `references/subagents-and-audit.md` 十项合稿接缝清单），发现问题一律回改对应分章草稿再重新运行 `assemble_bid.py` 装配。

完成标准：`assemble_bid.py`、`renumber_all.py` 与 `check_bid.py --scope full --pandoc-check` 均以 0 退出；跨章接缝零矛盾。

### 第 6 步 HTML+CSS / SVG 示意图批量转原生 Visio（`.vsdx`，仅在转 Word 前执行）

**时机门禁**：本步仅在文档定稿并明确需要输出 Word（`.docx`）前执行；分章编写、修订与审阅阶段跳过本步。照 `references/diagrams-and-visio.md` 将全书所有非原型 HTML 图源（含五类 UML 图、层次框图、纵向组成图、SVG 部署图与单源甘特图）批量转换为可编辑 Visio：

```bash
node <skill>/scripts/visio/export-html-to-svg.mjs <deliverable/images> <临时静态SVG目录>
python3 <skill>/scripts/visio/html_to_vsdx.py <临时静态SVG目录> -o <deliverable/vsdx>
python3 <skill>/scripts/visio/check_vsdx.py <deliverable/vsdx> <临时静态SVG目录>
```

完成标准：`check_vsdx.py` 全部通过（退出码 0），每张非原型图均在 `vsdx/` 下存在严格同名 `.vsdx`。

### 第 7 步 Markdown 转为可配置版式 Word（`.docx`）

照 `references/assembly-and-word.md` 生成并校验最终 `.docx`（用户提供了自定义排版规范时传入 `--style <自定义.json>`，否则默认应用 `assets/default-docx-style.json`）：

```bash
<venv>/bin/python <skill>/scripts/word/build_docx.py <deliverable/全书.md> \
  --vsdx-dir <deliverable/vsdx> [--style <自定义docx-style.json>] [--embed-mode auto|visio|png]
python3 <skill>/scripts/word/check_docx.py <deliverable/全书.md> [--style <自定义docx-style.json>]
```

- 正文（含各级有序编号条目）全部左右缩进 0 字符、首行缩进 2 字符、段前段后间距均为 0；一级章（第 1～7 章）默认新起一页；目录默认展示 1～3 级标题（全部靠左零缩进、点状前导符与右对齐动态页码），并独立分节无页码且不计入页数（正文第 1 章起从第 1 页编页）；
- 默认将所有插图放入 **1 列 2 行特制表格**（隐藏框线，防图文拆页）：第 1 行图片居中（非原型图嵌入可双击编辑的 Visio OLE 对象 + PNG 预览图，界面原型 `ui-*.png` 嵌入高清 PNG），第 2 行图题居中（黑体小四号）；
- 数据表格全框线（表头黑体五号居中跨页重复、正文宋体五号、表内文字段前段后 0 磅、单倍行距），表题位于表上方居中（黑体小四号）；
- LaTeX 块级与行内公式自动转为原生可编辑 Office Math（OMML）。

完成标准：`check_docx.py` 退出码 0 通过；若存在 OMML 回退公式，已核实原因并记录。

### 第 8 步 清洁收尾与交付汇报

1. 将废弃历史图移入 `未用/` 子目录，确认交付 Markdown 与 Word 文末干净无自检清单、草稿注记或过程路径残留。
2. 向用户交付汇报，涵盖：
   - 交付物路径清单（全书 `.md`、`.docx`、`images/`、`vsdx/`、分章源目录与工作基线路径）；
   - 采用的文档框架、图表编号模式与 Docx 版式说明（默认或自定义覆盖项）；
   - 实测规模统计（章节数、总字数、图数含 Visio 对象与原型图数、表数、OMML 公式数）；
   - 自动化门禁（`check_bid.py`、`check_vsdx.py`、`check_docx.py`）与独立盲审收口结论；
   - 替用户定下的口径假设、Word/Visio 已知提醒（首次打开 Word 确认更新目录域、双击图用 Visio 编辑）及待用户拍板确认事项。

## 用户看过提意见时

1. 先定性影响域：单处局部措辞直接改对应分章；凡涉及框架调整、术语全称、技术选型、语序、配图视角或 Docx 版式的意见，一律定性为**全局口径**。
2. 全局口径变更遵循闭环：先更新《全书编写基线》与禁词/白名单参数（或 `docx-style.json`）→ 按一文档一专审清查全部受影响分章与图 `.json` → 回改分章草稿与图源 → 重新执行第 5～7 步整合、转 Visio、出 Word 与全套门禁 → 以“原来 → 现在”对照说明汇报。

## 脚本速查

```text
# 绘图（纯 HTML+CSS UML、层次框图与纯 HTML+SVG 纵向组成图）
node <skill>/scripts/figure/gen-figure.mjs <定义.json或目录> <图目录>
node <skill>/scripts/figure/render-figures.mjs <图目录> [前缀] [--allow 词,词]
node <skill>/scripts/figure/gen-layers.mjs <框图定义.json> <输出.html>
node <skill>/scripts/figure/check-layers.mjs <框图.html> <检查目录>
node <skill>/scripts/figure/gen-composition.mjs <composition.json> <输出.html> [--png <输出.png>] [--no-png]

# 项目实施进度（单源 JSON 源头门禁、一键出表与纯 HTML+SVG 甘特图）
python3 <skill>/scripts/schedule/check_schedule.py <schedule-data.json> [--doc <项目实施计划.md>] [--emit-table] [--forbid 词,词] [--check-subsystems 分系统1,分系统2]
node <skill>/scripts/schedule/gen_gantt.mjs <schedule-data.json> <输出.html> [--png <输出.png>] [--allow-milestones]

# 分章整合、全书统一重编与综合门禁
python3 <skill>/scripts/assembly/assemble_bid.py --manifest <manifest.json> -o <全书.md> --collect-assets --renumber chapter
python3 <skill>/scripts/assembly/renumber_all.py <文档.md> --mode chapter|flat [--start-chapter 1] [--refresh-toc]
python3 <skill>/scripts/assembly/check_bid.py <文档.md> --scope full|requirements|overall|subsystem|perf|schedule [--start-chapter 1] --pandoc-check

# HTML+CSS/SVG → 原生可编辑 Visio (.vsdx)
node <skill>/scripts/visio/export-html-to-svg.mjs <图目录> <静态SVG临时目录> [关键字]
python3 <skill>/scripts/visio/html_to_vsdx.py <静态SVG临时目录> -o <vsdx目录>
python3 <skill>/scripts/visio/check_vsdx.py <vsdx目录> <静态SVG临时目录>

# Markdown → 可配置版式 Word (.docx)
<venv>/bin/python <skill>/scripts/word/build_docx.py <全书.md> --vsdx-dir <vsdx目录> [--style style.json] [--embed-mode auto|visio|png] [--include-toc]
python3 <skill>/scripts/word/check_docx.py <全书.md> [--style style.json]
```
