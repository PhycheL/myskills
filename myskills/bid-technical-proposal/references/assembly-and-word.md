# 全书整合、统一编号、引用校验与 Word 生成规范

本篇规定“先分章编写 → 后整书整合 → 统一编号与引用闭环 → 生成可配置版式 Word（`.docx`）”的完整工程工序与脚本参数。

## 一 分章整合（`assemble_bid.py`）

分章成稿始终是唯一修改源，全书总稿仅通过清单装配生成，杜绝手工复制粘贴导致的遗漏、图片断链与图表撞号。

### 1 编写整合清单（`work/manifest.json`）

```json
{
  "title": "XX项目技术方案",
  "include_toc": true,
  "chapter_heading_level": 2,
  "collect_assets": true,
  "assets_dir": "images",
  "sections": [
    { "file": "../chapters/01-概述.md", "target_chapter": 1, "heading_shift": 1 },
    { "file": "../chapters/02-需求理解分析.md", "target_chapter": 2, "heading_shift": 1, "asset_prefix": "c2" },
    { "file": "../chapters/03-总体技术方案设计.md", "target_chapter": 3, "heading_shift": 1, "asset_prefix": "c3" },
    { "heading": "## 4 分系统设计方案", "target_chapter": 4 },
    { "file": "../chapters/4.1-某分系统.md", "target_chapter": 4, "heading_shift": 0, "asset_prefix": "s4-1", "skip_sections": ["技术要求"] },
    { "file": "../chapters/4.2-某分系统.md", "target_chapter": 4, "heading_shift": 0, "asset_prefix": "s4-2", "skip_sections": ["技术要求"] },
    { "file": "../chapters/05-项目实施计划.md", "target_chapter": 5, "heading_shift": 1 },
    { "file": "../chapters/06-质量保证与监督.md", "target_chapter": 6, "heading_shift": 1 },
    { "file": "../chapters/07-售后服务保障机制.md", "target_chapter": 7, "heading_shift": 1 }
  ]
}
```

字段说明：
- `title`：省略或空串时不输出文档总标题，一级章采用 `# 1 ...`（`chapter_heading_level: 1`）；填写时输出 `# <title>`，一级章采用 `## 1 ...`（`chapter_heading_level: 2`）。
- `heading_shift`：将该分篇所有 Markdown 标题统一增减指定 `#` 级数（例如分篇独立起草时用 `# 2 需求理解分析`，合入带总标题全书时设 `heading_shift: 1` 变为 `## 2 需求理解分析`）。
- `asset_prefix`：启用 `collect_assets: true` 时，自动将各分章引用的 `.png` 及同名 `.html`/`.json` 复制到统一的 `deliverable/images/` 下并加前缀防重名（保留 `ui-` 前缀在最前，如 `ui-s4-1-field-tree.png`，确保原型图识别不受影响）。
- `skip_sections`：冻结保护照录招标原文的小节（默认 `["技术要求"]`，整合《技术响应偏离表》时可同时传入 `["技术响应偏离表"]` 并设 `"keep_captions": true`），整合与重编过程一字不改，且 `assemble_bid.py` 会自动透传至 `renumber_all.py`。

### 2 执行整合与统一重编

```bash
# 按一级章连续编号（默认：图 2-1、图 3-1、图 4-1、表 3-1）
python3 <skill>/scripts/assembly/assemble_bid.py \
  --manifest work/manifest.json \
  -o deliverable/技术方案.md \
  --renumber chapter

# 若用户要求全书单级连续编号（图 1、图 2…、表 1、表 2…），传 --renumber flat
```

整合自动完成的四项核心保障：
1. **防合稿撞号**：先在单篇作用域内将每篇自己的 `图 2-1`、`表 2-1` 映射为互不重叠的临时号段（如 `4-1001`、`4-2001`），再由 `renumber_all.py` 一次性连续重编，彻底解决多分系统各自从 1 编号导致的正文引用错乱。
2. **图表统一编号**：原子替换图片行 `![图 ...]`、图注行、表注行及正文全部图表引用；发现重号、混用风格或悬空引用立即报错并拒绝落盘。
3. **章节编号树与跨节引用闭环校验**：核验所有编号标题的同级连续性（无跳号、无倒序、无重号）、父子前缀一致及 `#` 级数与编号深度吻合；核验正文每一处 `第 X 章`、`X.Y 节`、`X.Y.Z 节` 在全书真实存在（自动豁免国标/军标号与照录原文区）。
4. **目录自动重建**：若启用 `include_toc: true`，自动按最新标题同步重建 1～3 级 `## 目录`（默认 `--toc-depth 3`）。

### 3 全书自动化综合门禁

```bash
python3 <skill>/scripts/assembly/check_bid.py deliverable/技术方案.md \
  --scope full \
  --pandoc-check \
  --allow-words "<甲方原词白名单>" \
  --forbid "<项目禁用词>" \
  --order-pairs "本地:云上" \
  --show-english
```

若检出任何错误或需整改的预警，一律回到对应分章 `.md` 或图 `.json` 修改，再重新执行 `assemble_bid.py` 与 `check_bid.py` 直至零错误通过。

## 二 Markdown 转为可配置版式 Word（`.docx`）

### 1 Python 依赖准备（仅需一次）

在本地磁盘工具目录创建虚拟环境安装 `python-docx`（必需）与 `latex2mathml`（用于把 LaTeX 公式转为 Word 原生可编辑 Office Math OMML，含公式时强烈建议安装）：

```bash
python3 -m venv /tmp/bid-docx-venv
/tmp/bid-docx-venv/bin/pip install python-docx==1.2.0 latex2mathml
```

`check_docx.py` 仅使用 Python 标准库，可直接用系统 `python3` 运行。

### 2 样式定制（不硬锁死 Docx 格式）

- 用户未提供格式要求时，不传 `--style`，自动使用 `<skill>/assets/default-docx-style.json`（完整落实默认 A4、页边距上/下 2.5 cm、左/右 2 cm、正文宋体小四且**全部正文段含各级编号条目均左右缩进 0 字符、首行缩进 2 字符、段前段后间距均为 0**、一至三级标题黑体小四且**一级章默认新起一页**、英文数字 Times New Roman、1.5 倍行距、**目录展示 1～3 级标题且全部靠左零缩进、带点状前导符与右对齐页码、目录独立分节无页码不算页数而正文从第 1 页起编**、页码宋体五号居中、表题上方居中黑体小四、图题下方居中黑体小四、数据表全框线表头黑体五号正文宋体五号且表内文字段前段后 0 磅、单倍行距、1 列 2 行特制图框表格隐藏框线居中）。
- 用户提供了自定义格式要求时，只需在工作目录新建一个增量覆盖 JSON（例如仅改页边距、标题字号、固定行距或让图框显示框线），脚本自动与默认配置深度合并：

```json
{
  "page": { "margin_left_cm": 2.5, "margin_right_cm": 2.5 },
  "headings": {
    "1": { "size_pt": 16.0, "bold": true },
    "2": { "size_pt": 14.0, "bold": true }
  },
  "line_spacing": { "rule": "exact", "value_pt": 22.0 },
  "figure_table": { "show_borders": true }
}
```

### 3 生成与独立校验命令

先完成 `diagrams-and-visio.md` 的 Visio 转换（确保 `deliverable/vsdx/` 已就绪），再生成并校验 `.docx`：

```bash
/tmp/bid-docx-venv/bin/python <skill>/scripts/word/build_docx.py \
  deliverable/技术方案.md \
  --vsdx-dir deliverable/vsdx \
  [--style work/custom-docx-style.json] \
  [--embed-mode auto] \
  [--include-toc]

python3 <skill>/scripts/word/check_docx.py \
  deliverable/技术方案.md \
  [--style work/custom-docx-style.json]
```

关键说明：
1. `--embed-mode` 支持三档：`auto`（默认：非原型图有 `.vsdx` 嵌可双击编辑的 Visio OLE 对象 + PNG 预览图，界面原型 `ui-*.png` 或无 `.vsdx` 嵌高清 PNG）、`visio`（强制要求所有非原型图均具备 `.vsdx`）、`png`（图框第 1 行一律嵌高分辨率 PNG，适用于招标严控文件体积或不需要内嵌 OLE 场景）。
2. 图框表格第 1 行样式 `FigureImage` 强制设为自动单倍行距并带 `keepNext`，既避免自定义固定行距把图片拦腰裁切（也避免 1.5 倍行距引入多余行高空白），又锁死图片与第 2 行图题永不跨页分离。
3. 含 LaTeX 公式的章节（如第 3.6 节）由 `math_to_omml.py` 自动转为 Word 可编辑 OMML；若输出报告显示 `原文回退 > 0`，先核对对应 LaTeX 语法或定界符，修完分章并重新整合再出 Word。
4. **技术响应偏离表动态页码范围域**：当偏离表已并入正式技术方案总稿（例如置于目录之后、第 1 章之前，作为独立一级标题 `# 技术响应偏离表`）时，`build_docx.py` 会自动为正文全部 1～6 级编号节埋入独立隐藏起止书签（`_SecS_<节号>` 位于该节标题段首，`_SecE_<节号>` 位于该节含全部子节的最后一个内容元素末尾，独立于目录 `_Toc*` 书签防止更新目录冲毁），并将偏离表“页码”列中的 `X.Y 节` 自动转为首行 `详见：`、下方逐行 `XXX节，p{PAGEREF _SecS_... \h} - p{PAGEREF _SecE_... \h}` 的原生 Word 域引用（找不到对应节号时直接报错拒绝落盘）；`check_docx.py` 同步校验全文档书签配对及表内全部 `PAGEREF` 域闭环。
5. 交付时提醒用户：目录已预置全部 1～3 级标题（靠左无缩进、点状前导符与估算页码）并自动分节不计页数（正文起始节从第 1 页起编）；在 Word 中首次打开 `.docx` 若提示“更新域”，点“是”（或全选 `Ctrl+A` / `Cmd+A` 后按 `F9` 更新全部域）即可将目录与偏离表所有页码范围刷新为 Word 实排精确页码；后续任意增删正文内容，全选更新域即可一键同步；在安装了 Visio（2013 及以上）的电脑上双击非原型图可直接编辑图形，未安装 Visio 时正常显示高清预览图不影响阅读与打印。
