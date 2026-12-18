# 全书配图规范、JSON 绘图语法与 HTML+CSS 转 Visio 指南

本篇规定全书四类黑白示意图（层次框图、纵向功能/模块组成图、部署架构图、五类纯 HTML+CSS UML 图）的选型与逻辑质量红线，提供自包含绘图脚本用法、JSON 定义速查，以及将各类 HTML+CSS/SVG 图无损转为原生可编辑 Visio（`.vsdx`）的完整流水线。

## 一 全书选图策略与各章边界

| 章节 / 场景 | 推荐图种 | 命名建议 | 核心边界 |
|---|---|---|---|
| 需求理解分析（第 2 章） | 组件图（定位/边界）、活动图（业务流）、状态图（受控状态） | `pos-`、`bnd-`、`flow-`、`state-` | 锁死“项目整体”与“单一黑盒”；**禁用 `sequence` 时序图**、不画口号图、不画与总体撞车的部署图和静态类图；外部节点显式使用标准英文 UML 构造型（`component`/`system`/`artifact`/`device`/`execution environment`/`external`） |
| 总体架构与部署（第 3 章） | 总体层次框图（`gen-layers.mjs`）、纵向系统模块组成图（`gen-composition.mjs`，设系统模块设计/功能组成章节时配用）、本地/云上部署图（纯白底黑线 SVG）、跨服务活动图/元模型类图/安全与扩展图 | `layers-`、`comp-`、`deploy-`、`flow-`、`data-`、`seq-`、`arch-` | 层次框图、纵向组成图与部署图、正文 100% 同名同构；部署图实线表在线网络、虚线表离线介质导出，虚线框专用于外部/非平台边界，云上区分交付组件与复用云组件，镜像仓库不画 Dockerfile |
| 分系统设计（第 4 章） | 分系统层次框图、纵向功能组成图（`gen-composition.mjs`，按需展示 2～3 级功能组成）、服务交互组件图、时序图、活动图、状态图、概念类图（按需）+ 3～6 张重点界面原型 | `layers-`、`comp-`、`arch-`、`seq-`、`flow-`、`state-`、`data-`、`ui-` | 无“前端界面”生命线/泳道；不拆画虚构内部子组件；非原型图必须有同名 `.html` 图源；界面原型以 `ui-` 开头豁免转 Visio |
| 实施/质保/售后（第 5～7 章） | 实施进度甘特图（`scripts/schedule/gen_gantt.mjs` 单源纯 HTML+SVG），质保/售后按需配流程图 | `plan-gantt-`、`qa-`、`ops-` | 甘特图单源驱动自 `schedule-data.json`、宽 `1100px` 折算高 `<=850px`、预留右侧节点标签外延区、零“旬”与零“春节”；其余章节精简实用不凑口号图 |

## 二 逻辑与语义质量把关（画图与盲审必查）

脚本自检零错误只代表版面不溢框、不压线，不代表业务语义正确。每张图落盘与盲审必过八关：

1. **单图体量与尺寸硬约束**：常规示意图宽度 <= `1100px`（2x PNG <= `2200px`），宽高比 <= `2.2`，按正文宽 `620px` 折算的排版高 <= `850px`；纵向组成图（`gen-composition.mjs`）默认全单排横向完全排列，画布宽度随模块与叶节点数自适应展开（上限 `2400px`）以保证缩印字号清晰，豁免 `1100px` 宽度与 `2.2` 宽高比上限（仍严守折算高 <= `850px` 与全部几何零溢出红线）；常规图核心节点控制在 7～14 个（时序图参与者 <= 6、消息 <= 20），每行文字 <= 12 字并用 `\n` 按词换行，图内绝不写图题与图号。
2. **审批/校验生效动作不前置且必有退回分支**：活动图中评审/校验动作框只写评审动作本身，先过判定菱形，仅在 `[通过]` 后才执行固化/锁定；每个核验/评审节点必须兼有通过与就近退回/阻断分支。
3. **安全与协同图须分流只读与变更**：前置权限密级校验通过后，必须经判定菱形分流——只读访问保留密级记审计后直接结束，仅变更操作进入编辑、冲突检测与编审主链。
4. **时序图分支包裹与回调方向**：仅校验通过才执行的写库/通知必须严密包在对应 `alt` 分支框内；外部服务回调本服务后，虚线返回必须指回发起回调的服务。
5. **状态图零跳步与零死胡同**：除终态外每个状态均有合法出边；待评审/待回滚状态须经选择伪状态兼画 `[批准]` 与 `[驳回]`；回滚落态与全书基线口径一致。
6. **并行活动不误画串行**：同一会话内同步伴随的动作（如故障注入与性能采集、验证达标后并行生成多类同源交付物）须并列展开，不画成前后串行。
7. **标准英文构造型**：统一用标准英文 UML 构造型（`«actor»`、`«service»`、`«component»`、`«system»`、`«artifact»`、`«device»`、`«execution environment»`、`«external»`），禁用中文构造型，且避免对静态文件误沿用 `external` 默认的 `«system»`。
8. **活动图菱形克制与汇合规范（反“满屏空菱形”红线）**：本技能活动图不含并发分叉/同步栏（Fork/Join），多条互斥分支或循环回边直连动作框/终态圆点均无语义歧义，菱形只用于真实条件或循环判定，严禁机械堆砌纯合并菱形（`gen-figure.mjs` 已内置硬拦截与告警）：
   - **严禁合并菱形级联（`merge → merge`）**：绝不串联多个纯合并菱形两两中转；
   - **严禁终态前画冗余合并菱形（`merge → final`）**：活动终态节点收到任一分支即结束，多条结束分支直接连向同一终态（四侧最多 4 条）或为早退异常分支设独立终态；
   - **紧邻“合并 → 判定”在总外部边数 ≤ 4 时必须合二为一**：按 UML 2.5 合画为单个复合菱形（如 2 进 2 出循环头或汇合即判），绝不拆成紧挨的两颗空菱形；
   - **禁止 2 进 1 出纯合并菱形紧接动作框（`merge(in=2) → action`）**：循环回边（如 `[仍有未处理项]`）、退回修订边或两条分支汇入同一动作框时，直接从不同侧连入动作节点，不专设 `m_loop` 或中转空菱形；3 条以上分支汇入同一动作框时，若动作框多侧可清晰直连亦优先去掉合并菱形；
   - **严禁 3 个及以上空菱形连续首尾相接（`d1 → d2 → d3` 糖葫芦串）**，单张活动图菱形总数严格控制在 **≤ 5 个**（常规 2～4 个）；同类前置参数/合法性预检应在动作框内合并表述，经单次判定分流，不把代码级细碎 `if/else` 照搬成连环空菱形，同时不得以删减核心异常或退回分支为代价。

## 三 自包含纯 HTML+CSS / SVG 绘图引擎用法

### 1 环境准备（Playwright + 本机 Chrome）

首次运行截图或转 Visio 时，若系统提示找不到 Playwright，在系统临时目录安装 `playwright-core`（只装库、不下载浏览器，直接调用本机 Chrome）：

```bash
npm install playwright-core --prefix /tmp/figure-playwright --cache /tmp/figure-playwright/npm-cache
export FIGURE_PLAYWRIGHT_DIR=/tmp/figure-playwright
# 若本机无 Chrome 可切换通道：export FIGURE_BROWSER_CHANNEL=msedge
```

### 2 纯 HTML+CSS UML 图（5 种图）

```bash
node <skill>/scripts/figure/gen-figure.mjs <定义.json或目录> <图目录>
node <skill>/scripts/figure/render-figures.mjs <图目录> [文件名关键字] [--allow 词,词] [--sheet <临时对照图目录>]
```

- **铁律**：禁止手改生成的 `.html`，一切布局与文案调整均改 `.json` 后重跑；多位并行写作者调 `render-figures.mjs` 必须带本人文件名前缀关键字；每张生成后的 `.png` 必须用 `read_file` 目视核验。
- JSON 定义速查（完整样例见 `<skill>/assets/examples/`）：
  - 共同字段：`type`（`sequence` | `activity` | `state` | `class` | `component`）、`title`（页面标题，不进图）。
  - `sequence`：`autonumber: true`、`participants: [{id, name, kind?: "actor"|"database", stereotype?}]`、`messages`（消息 `{from, to, text, kind?: "call"|"return"}`、片段 `{fragment: "alt", branches: [{guard, messages}]}` 或 `opt`/`loop`、注释 `{note, over: [a, b]}`）。
  - 网格四图共用：`nodes: [{id, kind?, row, col, text?, stereotype?, attributes?, activity?}]`（从 1 起）、`edges: [{from, to, label?, from_side?, to_side?, label_seg?, rel?, line?, arrow?, from_mult?, to_mult?}]`。
    - `activity`：`kind` 取 `action`（缺省）/`initial`/`final`/`decision`；可选 `lanes: [{name, cols?}]`。
    - `state`：`kind` 取 `state`（缺省）/`initial`/`final`/`choice`；`state` 可设 `activity`。
    - `class`：`attributes: [...]`，`rel` 取 `association`/`directed`/`composition`/`aggregation`/`generalization`/`dependency`。
    - `component`：`kind` 取 `component`（缺省）/`actor`/`database`/`external`；`line` 取 `solid`/`dashed`；`arrow` 取 `end`/`start`/`both`/`none`；可选 `groups: [{id, title, stereotype?, members: [...]}]`。

### 3 纯 HTML+CSS 层次框图

```bash
node <skill>/scripts/figure/gen-layers.mjs <框图定义.json> <输出.html>
node <skill>/scripts/figure/check-layers.mjs <框图.html> <临时检查目录>
```

- 定义结构：`{ title, width?, atom_max?, diagrams: [{ id, title, side?, layers: [{ name, zones: [{ name?, cols, atoms: [...] }], sources?: [...] } | { support: "××支撑" }] }] }`（`layers` 自上而下书写，表达上层依赖下层）。
- 检查目录生成的 `<图id>.png` 直接拷入图目录，并确保配对放好单图 `.html` 供后续转 Visio。

### 4 纯 HTML+SVG 纵向组成图

适用于总体技术方案的“系统模块设计/功能组成”总览，以及分系统/子工具的 2～3 级纵向树状功能组成图：

```bash
node <skill>/scripts/figure/gen-composition.mjs <composition.json> <输出.html> [--png <输出.png>] [--no-png]
```

- **风格与视觉规范（100% 遵循中国工程/军工/投标标准）**：
  1. **纯白底黑线直角扁平**：纯白背景（`#ffffff`）、纯黑直角矩形框（无阴影、无底纹填充、无圆角）、纯黑直角正交**无箭头**连线（表达“组成/分解”层级关系）、纯黑文字；图内绝不绘制图题与图号。
  2. **2～3 级纵向自上而下展开**：
     - 第 1 层（顶层根框）：单个横向矩形框，居中位于最上方，粗体横排居中，边框略粗（`1.8`）；
     - 第 2 层（一级模块框）：横向矩形框并列排布，横排粗体居中（支持 `\n` 手动折行或自动均衡折行），边框 `1.4`，同排等高齐平，严格水平居中于下属叶节点群正上方；
     - 第 3 层（最末级叶节点功能框）：纵向修长矩形框，全图等宽等高且顶底对齐，边框 `1.05`，常规字重自上而下竖排居中（每个汉字独占一行 `<tspan>` 居中垂直堆叠，连续 ASCII 词如 `TCP`、`C++`、`XML` 保持单行水平整体单元不拆散字母）；
     - 若所有模块均无 `children`（或 `modules` 简写为纯字符串数组），自动退化为 **2 级纵向组成图**（顶层根框直接分叉连向下方竖排叶节点框）。
  3. **正交分叉与默认全单排横向完全排列**：同级分叉横总线处于同一水平高度，奇数个子节点时中间竖线直通呈十字交叉，偶数个子节点时呈倒 T 分叉；**默认采用单排横向完全排列（不自动拆分为上下多排，亦不画左侧外绕线）**，画布宽度随模块与叶节点数量自适应紧凑展开（常规 3～5 模块保持 680～1080px 紧凑舒展；6～12+ 模块宽幅单排按清晰紧凑档位贴合内容展开，上限 `2400px`，无多余水平白边以保证同等 A4 页面宽下字号清晰；60 叶以上自动平滑递减叶宽与字号防溢框重叠）。**仅当用户明确要求折排并在 JSON 中显式指定 `rows` 或 `max_per_row` 时**，才按列对齐折为多排，并从顶排横总线最左侧外通道垂直引下主干总线贯通各排横总线，叶数较少的列仍采用全图统一叶宽并居中对齐在父模块正下方。
  4. **Visio 原生兼容与自动几何自检**：输出 `<div class="diagram"><svg viewBox="0 0 W H" ...>`，仅含扁平 `<line>`、`<rect>`、`<text>`/`<tspan>`（禁用 `transform`、`<use>`、`clipPath`、`filter`、`writing-mode`），竖排叶节点每字/单元独立 `<tspan>` 且行步长 `>= 1.15 * fontSize`（远高于 `export-html-to-svg.mjs` 的 `0.55 * size` 换行阈值），连线采用 `stroke-linecap="square"` 精确贴齐框边与拐角；脚本默认自动调用 Playwright + 本机 Chrome 截取 2x PNG，严格实测拦截 620px 宽折算高 `<= 850px`、全部文字不溢框不贴边、框体零重叠、竖排行距 `>= 1.1 * fontSize`、连线不穿框等硬几何红线；对单排横向完全展开产生的宽幅画布（宽 `> 1100px` 或宽高比 `> 2.2`）不再报错，仅在控制台输出温和提示并以退出码 `0` 干净通过。
- **JSON 定义速查**（单排 3 模块 8 叶样例见 `<skill>/assets/examples/composition-example.json`）：
  - 必填字段：`root`（顶层总框名称，支持 `\n`）、`modules`（非空数组，项为 `{ name: string, children?: string[] }`，或 2 级简写纯字符串数组）；
  - 可选字段：`title`（页面标题，不入图）、`width`（默认自适应紧凑贴合内容，单排宽幅支持至 `2400px`，也可显式指定 `[420, 2400]` 内的数值）、`max_per_row`（默认不限制，即全单排横向完全排列；仅在用户明确要求折排时显式指定如 `5`）、`rows`（正整数数组如 `[5, 5]` 或 `[4, 4, 2]`，仅在用户明确要求折排时显式指定每排模块数，之和须等于 `modules.length`）、`leaf_height`（叶框高度，默认按最长叶节点字数自适应上下留白）、`font_family`（字体栈，默认与全技能统一无衬线字体）。

## 四 HTML+CSS / SVG 批量转原生可编辑 Visio（`.vsdx`）

**转换时机铁律（严禁提前转 Visio）**：在单章起草、修改与独立盲审阶段，所有配图（UML 图、层次框图、纵向组成图、部署图与进度甘特图）一律仅保留 `.html` + `.png`（与 `.json` 数据源），**严禁提前转换为 `.vsdx`**。仅在文档定稿并明确进入转 Word（`.docx`）交付工序前，才执行以下批量转换流水线。

本技能整合升级了 `software-project-docs` 的 Visio 流水线，新增通用浏览器几何导出器 `export-html-to-svg.mjs`，**统一无损支持五类 HTML 图源**：纯 HTML+CSS UML 图（`.figure`）、纯 HTML+CSS 层次框图（`.diagram`）、纯 HTML+SVG 纵向组成图（`gen-composition.mjs`）、内嵌 `<svg>` 部署架构图，以及 `gen_gantt.mjs` 生成的纯白底扁平 `<svg>` 实施进度甘特图。

### 转换与校验命令（3 步闭环）

中间静态 SVG 目录放在系统临时目录（不污染交付目录）：

```bash
# 1. 在 Chrome 中将全部 HTML+CSS / SVG 图源压平为标准静态 SVG（保持精确画布尺寸与所有箭头语义）
node <skill>/scripts/visio/export-html-to-svg.mjs <deliverable/images> /tmp/bid-static-svg [文件名关键字]

# 2. 将静态 SVG 转为原生可编辑 Visio (.vsdx)（严格同名、方框内嵌文字、连线自动粘连）
python3 <skill>/scripts/visio/html_to_vsdx.py /tmp/bid-static-svg -o <deliverable/vsdx>

# 3. 校验全部 .vsdx 的 OPC 包结构、XML 良构、形状/连接点引用与页面尺寸
python3 <skill>/scripts/visio/check_vsdx.py <deliverable/vsdx> /tmp/bid-static-svg
```

### 转换能力与已知取舍（交付时向用户说明）

1. 方框、圆角框、菱形、椭圆、数据库圆柱（原生双 `Geometry` 节真椭圆弧单形状，文字居中于可视筒身，拖动不散架）、层次框图的层/分区/原子框以及纵向组成图的各级矩形框均转为 Visio 原生形状；不含子图形的方框居中文字（含纵向组成图叶节点竖排多行文字）与不与内部子图形碰撞的顶标题自动写入对应形状，双击可编辑、拖动不散架；含图标/子框的复合卡片内中/下文字保留精确原位避免重叠，竖排层标题保持竖排且无双线边框叠加。
2. 内嵌 `<svg>` 支持 `<use>` 递归展开与多 `M/m` 子路径 `<path>` 自动拆分；两端贴合方框/菱形/圆柱边界的连线按精确贴边距离优先转为粘连动态连接线，自动忽略细装饰竖条与图标内部无箭头短线；箭头自动映射为 Visio 内置线端（实心三角、开口箭头、空心三角、空心菱形、实心菱形模拟）；立体部署节点斜侧面、连线标签与类图成员文字为独立形状/文本框。
3. Visio 中文统一采用微软雅黑（`Microsoft YaHei`，文档语言 `zh-CN`）：图内主文字（UML 节点 `.t15` 主文、层次框图原子框/数据库/层标题/分区标题/侧栏框）统一加粗，解释性/次级文字（连线守卫与消息标签、构造型、类属性、状态内部活动、注释、部署图副说明等）保持常规细体，保证大图缩进 A4 页面后依然主次分明、清晰锐利。
