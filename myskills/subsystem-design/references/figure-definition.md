# 图的定义与生成

把图的定义（JSON）生成只用 HTML 与 CSS 画出的黑白 UML 图，再截成 PNG 放进文档。图里不用 Mermaid、SVG、canvas，页面里没有脚本。支持五种图：时序图、活动图（也画一般流程图）、状态图、概念数据关系图（类图）、组件图（总体架构、服务上下文、模块组成、部署）。

你只写定义：节点放在第几行第几列、连线从哪到哪、写什么字。像素坐标、连线走向、标签位置都由脚本算，不用也不能手写。

## 文件

下文的 `<技能目录>` 指本技能所在的目录。

- `<技能目录>/scripts/gen-figure.mjs`：生成。每个定义生成一个同名 .html。
- `<技能目录>/scripts/render-figures.mjs`：截图与自检。把 .html 里的图本体截成同名 .png，并检查文字溢出、重叠、压线、尺寸和英文。
- `<技能目录>/scripts/lib/`：两个脚本共用的模块（文字宽度、HTML 部件、定义检查、时序图排版、网格排版引擎、四种网格图、查找 Playwright 并启动浏览器）。写图时不用看。
- `<技能目录>/assets/examples/`：每种图一个完整例子（定义、生成的 HTML、截图），可以照着改。

## 用法

在任何目录下运行都行，相对路径按当前目录解析：

```text
node <技能目录>/scripts/gen-figure.mjs <定义.json 或 定义目录> <输出目录>
node <技能目录>/scripts/render-figures.mjs <html 目录> [文件名关键字] [--allow 词,词] [--sheet <对照图目录>] [--per-sheet 4]
```

### gen-figure.mjs

- 给文件时只生成它；给目录时取其中全部 .json（不进子目录）。输出目录不存在时自动建。
- 每张图打印一行“名称：种类，宽×高 → 路径”，下面列出“需留意”。“需留意”只是提示，图照常生成，要逐条看。
- 定义有错时打印“错误：字段路径：说明”，这张图不生成，退出码为 1；参数不对、找不到定义时退出码为 2。

### render-figures.mjs

- 处理目录里的全部 .html（不进子目录）；给了文件名关键字时只处理文件名含它的，如只重截 state 开头的几张。
- 用本机 Chrome 打开每个 .html，等字体就绪后把图本体（.figure）截成同名 .png，2 倍像素密度，与 HTML 同目录。页面上方的标题不截。
- 每张图打印“文件名：宽×高”，没有问题时接“没有问题”，有问题时下面逐条列“问题：……”；最后一行是“自检：N 张图都没有问题”或“自检：N 处问题”。
- 有问题时退出码为 1，截图与对照图照常生成；参数不对、目录里没有 .html、找不到 Playwright 或浏览器时退出码为 2。

自检在浏览器里按实际排出来的样子查，逐项是：

- 文字越出所在的框（节点、标签、分组标题、片段标签）；
- 一行文字意外折行；
- 文字、节点、连线、箭头超出图的边界、被截断；
- 节点互相重叠；
- 连线穿过节点（时序图的生命线、注释框的折角不算）；
- 两条连线叠在同一条线上（同一条连线自己的几段不算）；
- 标签压住节点、别的标签、连线或箭头；
- 图宽超过 1100 像素；
- 宽高比大于 2.2；
- 图中出现放行清单以外的英文单词（«actor» 这类构造型不算）。

放行清单缺省是：TCP、UDP、DDS、CRC、IDL、XML、ID、CPU、Java、C、C++、PNG、SVG、PDF、JSON、Word、Excel、ICD、GJB438、LSB、MSB、BCD、UML、IP、IPv4、IPv6、HTTP、HTTPS、QoS、CSV，以及时序图片段的关键字 alt、opt、loop。英文按“字母开头，后接字母、数字、下划线，末尾可带 ++ 或 #”切词，区分大小写。

- `--allow 词,词`：在放行清单上追加，逗号分隔，如 `--allow Linux,SM4`，只对本次运行有效。确需保留的英文追加后在汇报里说明。
- `--sheet <对照图目录>`：把本次截的图拼成对照图，每页两列，每张小图上方标出文件名，依次写成 sheet-1.png、sheet-2.png……，供一次过目多张。目录不存在时自动建。对照图放在系统临时目录，不要放进文档目录。
- `--per-sheet N`：对照图每页几张，4～6，缺省 4。

### Playwright 与浏览器

截图要用 Playwright 驱动本机 Chrome。render-figures.mjs 与打印 PDF 的 html-to-pdf.mjs 用同一个查找办法（`lib/launch-browser.mjs`）：

- 依次在这些目录里找 playwright 或 playwright-core：环境变量 `FIGURE_PLAYWRIGHT_DIR` 指向的目录；当前目录；当前目录下一级的各子目录（不进以点开头的目录与 node_modules）。每个目录按 Node 的规则连同上级目录的 node_modules 一起找。
- 都找不到时，脚本报出找过的地方，并给出在系统临时目录安装的命令，照做即可：

  ```text
  npm install playwright-core --prefix <系统临时目录>/figure-playwright --cache <系统临时目录>/figure-playwright/npm-cache
  export FIGURE_PLAYWRIGHT_DIR=<系统临时目录>/figure-playwright
  ```

  只装库，不下载浏览器；`--cache` 用来绕开用户级 npm 缓存的权限问题。报错里的命令已经填好了本机系统临时目录的实际路径。
- 浏览器用本机安装的 Chrome；没有 Chrome 时设环境变量 `FIGURE_BROWSER_CHANNEL` 换成别的通道，如 msedge、chromium。

### 一张图的流程

1. 写定义 .json。
2. 运行 gen-figure.mjs，改掉全部“错误”，逐条看“需留意”。
3. 运行 render-figures.mjs，直到没有“问题”。
4. 用 Read 打开 PNG 亲眼看一遍：线接在该接的边上、箭头方向对、文字清楚、疏密合适。不满意就改定义（行列、换行、提示），重新生成。HTML 与 PNG 只由脚本生成，不手改。

## 共同约定

- 一个 .json 一张图。文件名就是输出的 HTML、PNG 的名字，用小写英文加短横线，如 seq-version-publish.json。
- type：sequence、activity、state、class、component 之一，必填。
- title：页面标题，只进 HTML 的 `<title>` 和页面上方的标题，不进图；截图只截图本体。图题、图号写在文档的图注里。可省略，缺省为文件名。
- 字段写错（拼错、多写）、取值不对都会报错，报错带字段路径，如 edges[3].from，照着改。
- 换行：文字里写 \n 手动换行，按词断开（不要把“版本管理”断成“版本”“管理”以外的样子）。脚本不自动折行。
- 构造型只写名称，脚本加书名号：写 "stereotype": "service"，图里是 «service»。
- 图里只写中文和通行缩写（TCP、UDP、DDS、ID、CRC、JSON 等）。英文单词、英文标识符、类名、表名、接口路径、文件名都不进图；render-figures.mjs 会报出放行清单以外的英文。
- 标识 id 用英文字母开头，只含字母、数字、下划线、短横线，在一张图里不重复。id 不显示在图上。

## 时序图（sequence）

顶层字段：

- participants：参与者，从左到右排，必填。每项：
  - id：标识，必填。
  - name：显示的名称，必填，可用 \n 换行。
  - kind：actor（角色，框里加 «actor»）或 database（画成圆柱），其余参与者不写。
  - stereotype：构造型，如 system、service，选填（actor 自带 «actor»）。
- messages：按时间先后排列的条目，必填。每项是下面四种之一。
  - 消息：from、to（参与者 id，必填）、text（消息文字，必填，可用 \n 换行）、kind（call 请求，缺省；return 返回）。请求画实线实心箭头，返回画虚线开口箭头。from 与 to 相同时是自调用。
  - alt 片段：{ "fragment": "alt", "branches": [ { "guard": "条件", "messages": [ … ] }, … ] }，至少两个分支。
  - opt、loop 片段：{ "fragment": "opt", "guard": "条件", "messages": [ … ] }，loop 同样写法。
  - 注释：{ "note": "文字", "over": ["参与者"] }，横跨几个参与者时写首尾两个：["a", "c"]。
  - guard 只写条件，不写方括号，脚本会加；片段里可以再套片段。
- autonumber：true 时消息按出现顺序编号（“1. ”），缺省 false。

最小例子：

```json
{
  "type": "sequence",
  "title": "保存表单的交互",
  "autonumber": true,
  "participants": [
    { "id": "user", "name": "表单设计人员", "kind": "actor" },
    { "id": "ui", "name": "前端界面" },
    { "id": "svc", "name": "表单管理服务" },
    { "id": "db", "name": "表单数据库", "kind": "database" }
  ],
  "messages": [
    { "from": "user", "to": "ui", "text": "编辑字段后保存" },
    { "from": "ui", "to": "svc", "text": "提交表单定义" },
    { "from": "svc", "to": "svc", "text": "校验字段" },
    { "fragment": "alt", "branches": [
      { "guard": "校验通过", "messages": [
        { "from": "svc", "to": "db", "text": "写入表单" },
        { "from": "svc", "to": "ui", "text": "保存成功", "kind": "return" }
      ] },
      { "guard": "校验不通过", "messages": [
        { "from": "svc", "to": "ui", "text": "错误清单", "kind": "return" }
      ] }
    ] }
  ]
}
```

参与者之间的距离由脚本按消息文字的长短算，消息文字越长，图越宽。

## 网格图的共同写法（activity、state、class、component）

这四种图把节点放在网格里，连线由脚本自动走正交折线。

- nodes：节点，必填。每项：
  - id：标识，必填。
  - kind：节点种类，各种图的取值见下文，每种图的第一种是缺省值。
  - row、col：所在的行、列，从 1 开始，必填。一格只放一个节点。
  - text：节点上的文字，可用 \n 换行（起点、终点、判断、选择这几种没有文字）。
- edges：连线。每项：
  - from、to：两端节点的 id，必填。
  - label：连线上的文字，选填，可用 \n 换行。
  - from_side、to_side：指定从起点哪一侧出、从终点哪一侧进，取值 top、right、bottom、left，选填。
  - label_seg：把标签放在路线的第几段（从起点数，从 1 开始），选填。看过图、标签位置不合适时再用。

排版规则：

- 列宽、行高取该列、该行最大的节点；节点在格子里居中，同一列的动作、状态、组件拉成一样宽。
- 列与列、行与行之间是走线的通道，宽窄由脚本按通过的线数和标签自动定。
- 相连的节点放在同一行或同一列、中间不隔别的节点，线就是直的；隔着节点时线会绕开。空着的行列可以留作走线的空间。
- 两个节点之间有两条线（如往返）时，自动排成两条平行线。
- 标签默认放在路线里最长的一段旁边（活动图放在第一段，紧挨判断）：横线写在线上方，竖线写在线右侧；放不下时换到下方、左侧或别的段，再不行就加宽通道。

### 活动图（activity）

- kind：action（动作，圆角框，缺省）、initial（起点，实心圆）、final（终点，牛眼）、decision（判断或合并，菱形，没有文字）。
- 连线箭头画在 to 一端。守卫写在判断的出边上，自己加方括号：{ "from": "d1", "to": "save", "label": "[格式正确]" }。
- 合并：几条分支汇合时先连到一个 decision，再从它连出一条。
- lanes：泳道，选填。按列从左往右分：[{ "name": "用户" }, { "name": "前端界面", "cols": 2 }]，cols 是这条泳道占的列数（缺省 1）。全部泳道合起来要盖住所有节点所在的列。
- 流向默认自上而下：脚本偏好从节点下边出、从上边进。

```json
{
  "type": "activity",
  "title": "导入表单定义",
  "lanes": [ { "name": "用户" }, { "name": "前端界面", "cols": 2 } ],
  "nodes": [
    { "id": "start", "kind": "initial", "row": 1, "col": 1 },
    { "id": "pick", "text": "选择定义文件", "row": 2, "col": 1 },
    { "id": "parse", "text": "解析文件", "row": 3, "col": 2 },
    { "id": "ok", "kind": "decision", "row": 4, "col": 2 },
    { "id": "save", "text": "保存导入结果", "row": 5, "col": 2 },
    { "id": "report", "text": "列出错误", "row": 5, "col": 3 },
    { "id": "end", "kind": "final", "row": 6, "col": 2 }
  ],
  "edges": [
    { "from": "start", "to": "pick" },
    { "from": "pick", "to": "parse" },
    { "from": "parse", "to": "ok" },
    { "from": "ok", "to": "save", "label": "[格式正确]" },
    { "from": "ok", "to": "report", "label": "[格式有误]" },
    { "from": "save", "to": "end" },
    { "from": "report", "to": "end" }
  ]
}
```

### 状态图（state）

- kind：state（状态，圆角框，缺省）、initial（初始伪状态）、final（终止状态）、choice（选择伪状态，菱形）。
- state 可加 activity：一行内部活动，画在状态名下方的分隔格里，如 "activity": "每十秒发心跳"。
- 迁移的 label 写“事件[守卫]”，可以只有事件或只有守卫，可用 \n 换行。从 choice 引出的迁移只写守卫。
- 自迁移：from 与 to 相同。缺省画在节点右上角（from_side 为 right、to_side 为 top）；换角时写相邻的两侧，如 "from_side": "bottom", "to_side": "right"，只写一侧时另一侧自动取相邻的。

```json
{
  "type": "state",
  "title": "终端设备的状态",
  "nodes": [
    { "id": "init", "kind": "initial", "row": 1, "col": 1 },
    { "id": "offline", "text": "离线", "row": 2, "col": 1 },
    { "id": "online", "text": "在线", "activity": "每十秒发心跳", "row": 2, "col": 2 },
    { "id": "busy", "text": "执行任务", "row": 3, "col": 2 },
    { "id": "end", "kind": "final", "row": 3, "col": 1 }
  ],
  "edges": [
    { "from": "init", "to": "offline" },
    { "from": "offline", "to": "online", "label": "注册成功" },
    { "from": "online", "to": "busy", "label": "收到任务" },
    { "from": "busy", "to": "online", "label": "任务结束" },
    { "from": "busy", "to": "busy", "label": "下一项任务" },
    { "from": "online", "to": "offline", "label": "心跳超时" },
    { "from": "offline", "to": "end", "label": "注销" }
  ]
}
```

### 概念数据关系图（class）

- kind 只有 class（缺省，可不写）。text 是类名（粗体）；attributes 是属性，一项一行，写中文名，不写类型，取值用“｜”列出，如 "是否必填：是｜否"；stereotype 写构造型，如 enumeration（枚举的取值也写在 attributes 里）、abstract。
- 连线的 rel 是关系种类（缺省 association）：
  - association：关联，实线，无箭头。
  - directed：有向关联，实线，开口箭头在 to 一端。
  - composition：组合，实心菱形在 from 一端。from 写整体，to 写部分。
  - aggregation：聚合，空心菱形在 from 一端。from 写整体，to 写部分。
  - generalization：泛化，空心三角在 to 一端。from 写子类，to 写父类。
  - dependency：依赖，虚线，开口箭头在 to 一端。
- from_mult、to_mult：两端的多重性，如 "1"、"0..*"、"1..*"，写在靠近对应节点的一端。label 写关系名称。
- 关系连成一条链时不要排成一行或一列，核心实体放在中间，其余围着它展开。

```json
{
  "type": "class",
  "title": "填报任务与表单",
  "nodes": [
    { "id": "task", "text": "填报任务", "attributes": ["任务名称", "截止日期"], "row": 1, "col": 1 },
    { "id": "form", "text": "表单", "attributes": ["表单名称", "版本号"], "row": 1, "col": 2 },
    { "id": "field", "text": "字段", "attributes": ["字段名称", "是否必填"], "row": 2, "col": 2 },
    { "id": "channel", "text": "填报渠道", "stereotype": "enumeration", "attributes": ["网页", "移动端", "接口导入"], "row": 2, "col": 1 }
  ],
  "edges": [
    { "from": "task", "to": "form", "rel": "aggregation", "from_mult": "0..*", "to_mult": "1..*", "label": "使用" },
    { "from": "form", "to": "field", "rel": "composition", "from_mult": "1", "to_mult": "1..*", "label": "包含" },
    { "from": "task", "to": "channel", "rel": "dependency", "label": "取值于" }
  ]
}
```

### 组件图（component）

- kind：component（组件，缺省）、actor（角色，框里加 «actor»）、database（数据库，圆柱）、external（外部系统，缺省加 «system»）。
- text 的第一行是名称（粗体），其余各行是说明（小一号），如 "前端界面\n浏览与编辑"。component 与 external 可写 stereotype，如 component、service、device。
- 连线：line 为 solid（实线，缺省，实心箭头）或 dashed（虚线，开口箭头）；arrow 为 end（箭头在 to 一端，缺省）、start、both、none。label 写交换的内容，如“请求与应答”。
- groups：分组框，选填。每项：
  - id：标识，必填，不与节点重名。
  - title：标题，必填，写在框内左上角；stereotype 选填，如 service、device。
  - members：成员，写节点 id 或分组 id，必填。
  - 框画在成员所占行列的外围：这个范围里不能有别的节点；分组最多套一层（分组里的分组不能再含分组）；不相干的分组放在不重叠的行列里；一个成员只归一个分组。
- 从外面连进分组的线，尽量从侧面或标题右边进；脚本会自动避开标题，实在避不开时加宽分组左侧的留白。

```json
{
  "type": "component",
  "title": "表单管理的组成",
  "nodes": [
    { "id": "user", "kind": "actor", "text": "表单设计人员", "row": 1, "col": 1 },
    { "id": "ui", "stereotype": "component", "text": "前端界面\n浏览与编辑", "row": 1, "col": 2 },
    { "id": "edit", "text": "表单编辑", "row": 2, "col": 1 },
    { "id": "check", "text": "发布校验", "row": 2, "col": 2 },
    { "id": "db", "kind": "database", "text": "表单数据库", "row": 3, "col": 2 },
    { "id": "collect", "kind": "external", "text": "数据填报系统", "row": 2, "col": 3 }
  ],
  "groups": [
    { "id": "svc", "title": "表单管理服务", "stereotype": "service", "members": ["edit", "check"] }
  ],
  "edges": [
    { "from": "user", "to": "ui", "label": "操作" },
    { "from": "ui", "to": "check", "label": "请求与应答", "arrow": "both" },
    { "from": "edit", "to": "check", "label": "提交校验" },
    { "from": "check", "to": "db", "label": "读写" },
    { "from": "check", "to": "collect", "label": "下发", "line": "dashed" }
  ]
}
```

部署图用同一种写法：运行节点画成分组（stereotype 写 device 或 execution environment 这类构造型），其中的部件是 component 节点。

## 尺寸建议

图放进 A4 页面宽度（约 1100 CSS 像素）后字要看得清。

- 宽度：在 1100 像素以内，宽高比不大于 2.2；render-figures.mjs 超出时报问题。大致估算：一列约等于节点宽（120～200 像素）加通道（40～80 像素），四列约 800～1000 像素。
- 时序图：参与者 6 个以内（消息文字长时 5 个以内）；消息 20 条左右以内；每行 12 个字以内，长了用 \n 换行。
- 活动图：节点 18 个以内，泳道 4 条以内，列 4～5 列以内。
- 状态图：状态 8 个左右以内（连同伪状态 14 个以内）。
- 概念数据关系图：类 12 个以内，每个类的属性 8 个以内。
- 组件图：节点 16 个以内，列 4 列以内，分组套一层。
- 每行文字 12 个字以内，一个框里的文字 3 行以内；gen-figure.mjs 对超过的行给出“需留意”。
- 该拆图的时候：超过上面的数量；一张图里讲了两件不相干的事；交叉的线多到要用好几处提示才理顺。拆开的图各自完整，靠图注和正文衔接。

## 常见问题怎么调

- 线绕远了：把相连的节点挪到同一行或同一列，中间别隔着节点；或用 from_side、to_side 指定出入的侧。
- 交叉多：调换节点的行列顺序，让彼此相连的节点挨着；一个节点连很多线时把它放在中间。
- 标签压线、放不下（gen-figure.mjs 报“标签放不下”，render-figures.mjs 报“标签压线”）：先把标签按词换行；再用 label_seg 换一段；还不行就在两个节点之间留一个空行或空列，给标签腾地方。
- 标签离它的线远、看不出是哪条线的：用 label_seg 换到更长的一段，或调整节点位置让这条线变直。
- 分组标题被进出分组的线挡住：给这些线加 to_side 或 from_side，从分组的侧面进出。
- 自迁移的环压住别的线：换一个角，如 "from_side": "left", "to_side": "top"。
- 图太宽：减少列数，把长名称换行，时序图的消息文字换行，或拆图。
- 图太扁（宽高比大于 2.2）：改成多行少列的排法，或拆图。
- 文字越出框：多半是用了特殊字符或很长的英文缩写，换行或改短。
- 出现了不该有的英文：改成中文；确需保留的缩写用 --allow 追加，并在汇报里说明。

## 已知限制

- 节点只能占一个格子，不能跨行跨列；需要居中时用奇数列、放在中间一列。
- 标签只能放在线段旁边。若一条线所有段都放不下，脚本会加宽通道再排，三次仍不行时报“需留意”并留在压得最少的位置，要按上一节手动调。
- 小节点（起点、终点、判断、选择）的一侧最好只接一条线；同一侧接了两条线时，两条线在顶点处会合成一点。
- 时序图没有激活条，也没有 par、break 等片段；注释只能横跨参与者，不能写在左侧或右侧。
- 自迁移只能绕节点的一个角（相邻两侧），不能出入同一侧。
- 文字宽度按苹方字体估算；在没有苹方的机器上截图，个别框可能偏紧，render-figures.mjs 会报出来。
