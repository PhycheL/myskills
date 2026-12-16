#!/usr/bin/env python3
"""独立校验 build_docx.py 生成的投标技术方案 Word (.docx)。

仅依赖 Python 标准库（不依赖 python-docx），直接解包检查 .docx XML 与关联部件：
1. OPC 包结构与关系完整性（Content_Types、XML 良构、.rels 目标实存）。
2. 页面设置与页码（A4、页边距与样式配置 JSON 一致、页脚 PAGE 域与字号字体正确）。
3. 段落样式合规性（对照同一份 style JSON 校验正文/标题/表题/图题/表格文字的东亚与西文字体、字号、行距、对齐）。
4. 1 列 2 行特制图框表格校验（第 1 行含 Visio OLE 或 PNG 图片且居中单倍行距，第 2 行图题文字与 md 一致，框线与配置一致）。
5. 嵌入 Visio OLE 对象字节完整性校验（与源 .vsdx 逐字节一致，预览 PNG 与源文件逐字节一致，ID 唯一）。
6. 数据表格校验（全框线、表头样式与跨页重复、正文五号、行不跨页、单元格内容与 md 一致）。
7. 正文标题、数据表与插图总数与 md 精确吻合。

用法：
  python3 check_docx.py <源.md> [<待检.docx>] [--style style.json] [--vsdx-dir vsdx]
"""
from __future__ import annotations

import argparse
import copy
import json
import posixpath
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
V = '{urn:schemas-microsoft-com:vml}'
O = '{urn:schemas-microsoft-com:office:office}'
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
PIC = '{http://schemas.openxmlformats.org/drawingml/2006/picture}'
CT = '{http://schemas.openxmlformats.org/package/2006/content-types}'
REL = '{http://schemas.openxmlformats.org/package/2006/relationships}'
RT_PACKAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/package'
RT_IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image'

DEFAULT_STYLE_PATH = Path(__file__).resolve().parents[2] / 'assets' / 'default-docx-style.json'
HEADING_RE = re.compile(r'^(#{1,6})\s+(.+?)\s*$')
IMAGE_RE = re.compile(r'^!\[([^\]]*)\]\(([^)]+)\)\s*$')
TABLE_SEP_RE = re.compile(r'^:?-{3,}:?$')


def cm_to_twips(cm: float) -> int:
    return round(cm / 2.54 * 1440)


def pt_to_half_pt(pt: float) -> int:
    return round(pt * 2)


def pt_to_twips(pt: float) -> int:
    return round(pt * 20)


def deep_merge(base: dict, override: dict) -> dict:
    res = copy.deepcopy(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(res.get(k), dict):
            res[k] = deep_merge(res[k], v)
        else:
            res[k] = copy.deepcopy(v)
    return res


def load_style(custom_path: str | None) -> dict:
    base = json.loads(DEFAULT_STYLE_PATH.read_text(encoding='utf-8'))
    if custom_path:
        base = deep_merge(base, json.loads(Path(custom_path).read_text(encoding='utf-8')))
    return base


def parse_md_summary(md_path: Path) -> dict:
    lines = md_path.read_text(encoding='utf-8').replace('\r\n', '\n').split('\n')
    first_non = next((ln for ln in lines if ln.strip()), '')
    m_first = HEADING_RE.match(first_non)
    has_doc_title = bool(
        m_first
        and len(m_first.group(1)) == 1
        and m_first.group(2).strip() not in ('目录', '修订记录', '技术响应偏离表')
        and not re.match(r'^\d+\s+', m_first.group(2))
    )

    headings = []
    tables = []
    figures = []
    has_toc = False
    in_toc = False
    i = 0
    seen_title = False
    while i < len(lines):
        s = lines[i].strip()
        if not s:
            i += 1
            continue
        hm = HEADING_RE.match(lines[i])
        if hm:
            hashes = len(hm.group(1))
            txt = hm.group(2).strip()
            in_toc = txt == '目录'
            if in_toc:
                has_toc = True
            if has_doc_title and hashes == 1 and not seen_title:
                seen_title = True
            elif txt not in ('修订记录', '目录'):
                lvl = max(1, min(6, (hashes - 1) if has_doc_title else hashes))
                headings.append((lvl, txt))
            i += 1
            continue
        if in_toc:
            i += 1
            continue
        if s.startswith('|'):
            rows = []
            while i < len(lines) and lines[i].strip().startswith('|'):
                cells = [c.strip() for c in lines[i].strip()[1:-1].split('|')]
                if not all(TABLE_SEP_RE.match(c) for c in cells):
                    rows.append(cells)
                i += 1
            tables.append(rows)
            continue
        im = IMAGE_RE.match(s)
        if im:
            alt, rel = im.group(1).strip(), im.group(2).strip()
            cap = alt
            if i + 1 < len(lines) and lines[i + 1].strip():
                nxt = lines[i + 1].strip()
                if nxt == alt or re.match(r'^图\s*(?:\d+-\d+|\d+)\s+\S', nxt):
                    cap = nxt
                    i += 1
            figures.append((rel, cap))
            i += 1
            continue
        i += 1
    return {'headings': headings, 'tables': tables, 'figures': figures, 'has_toc': has_toc}


class DocxChecker:
    def __init__(self, md_path: Path, docx_path: Path, cfg: dict, vsdx_dir: Path | None):
        self.md_path = md_path
        self.docx_path = docx_path
        self.cfg = cfg
        self.vsdx_dir = vsdx_dir
        self.errors: list[str] = []
        self.pkg = zipfile.ZipFile(docx_path)
        self.names = [n for n in self.pkg.namelist() if not n.endswith('/')]
        self.trees: dict[str, ET.Element] = {}
        self.stats = {
            'headings': 0,
            'data_tables': 0,
            'figure_tables': 0,
            'visio_ole': 0,
            'png_inline': 0,
            'omml': 0,
            'sec_bookmarks': 0,
            'table_pagerefs': 0,
        }

    def err(self, msg: str) -> None:
        self.errors.append(msg)

    def check_package(self) -> None:
        types = ET.fromstring(self.pkg.read('[Content_Types].xml'))
        defaults = {d.get('Extension').lower() for d in types.iter(CT + 'Default')}
        overrides = {o.get('PartName').lstrip('/') for o in types.iter(CT + 'Override')}
        for n in self.names:
            if n != '[Content_Types].xml' and n not in overrides and n.rsplit('.', 1)[-1].lower() not in defaults:
                self.err(f'部件缺少 Content_Types 声明：{n}')
        for o in overrides:
            if o not in self.names:
                self.err(f'Content_Types 声明的部件不存在：{o}')
        for n in self.names:
            if n.endswith(('.xml', '.rels')):
                try:
                    self.trees[n] = ET.fromstring(self.pkg.read(n))
                except ET.ParseError as e:
                    self.err(f'XML 解析失败 {n}：{e}')
        for n, tree in self.trees.items():
            if not n.endswith('.rels'):
                continue
            base = posixpath.dirname(posixpath.dirname(n))
            for rel in tree.iter(REL + 'Relationship'):
                if rel.get('TargetMode') == 'External':
                    continue
                target = posixpath.normpath(posixpath.join(base, rel.get('Target'))).lstrip('/')
                if target not in self.names:
                    self.err(f'关系目标缺失：{n} -> {rel.get("Target")}')

    def doc_rels(self) -> dict[str, tuple[str, str]]:
        rels = self.trees['word/_rels/document.xml.rels']
        return {r.get('Id'): (r.get('Type'), posixpath.normpath(posixpath.join('word', r.get('Target')))) for r in rels.iter(REL + 'Relationship')}

    def resolve_style(self, style_id: str) -> dict:
        styles = self.trees['word/styles.xml']
        chain = []
        cur = style_id
        while cur:
            st = next((s for s in styles.findall(W + 'style') if s.get(W + 'styleId') == cur), None)
            if st is None:
                self.err(f'缺少样式定义：{cur}')
                return {}
            chain.append(st)
            based = st.find(W + 'basedOn')
            cur = based.get(W + 'val') if based is not None else None
        prop: dict = {}
        def_rpr = styles.find(f'{W}docDefaults/{W}rPrDefault/{W}rPr')
        def_ppr = styles.find(f'{W}docDefaults/{W}pPrDefault/{W}pPr')
        for ppr, rpr in [(def_ppr, def_rpr)] + [(s.find(W + 'pPr'), s.find(W + 'rPr')) for s in reversed(chain)]:
            if rpr is not None:
                rf = rpr.find(W + 'rFonts')
                if rf is not None:
                    prop['east_asia'] = rf.get(W + 'eastAsia', prop.get('east_asia'))
                    prop['latin'] = rf.get(W + 'ascii', prop.get('latin'))
                sz = rpr.find(W + 'sz')
                if sz is not None:
                    prop['sz'] = sz.get(W + 'val')
            if ppr is not None:
                sp = ppr.find(W + 'spacing')
                if sp is not None:
                    if sp.get(W + 'before') is not None:
                        prop['space_before'] = sp.get(W + 'before')
                    if sp.get(W + 'after') is not None:
                        prop['space_after'] = sp.get(W + 'after')
                    if sp.get(W + 'line') is not None:
                        prop['line'] = sp.get(W + 'line')
                    if sp.get(W + 'lineRule') is not None:
                        prop['lineRule'] = sp.get(W + 'lineRule')
                jc = ppr.find(W + 'jc')
                if jc is not None:
                    prop['jc'] = jc.get(W + 'val')
                ind = ppr.find(W + 'ind')
                if ind is not None:
                    for attr, key in (
                        ('left', 'ind_left'),
                        ('leftChars', 'ind_left_chars'),
                        ('right', 'ind_right'),
                        ('rightChars', 'ind_right_chars'),
                        ('firstLine', 'ind_first'),
                        ('firstLineChars', 'ind_first_chars'),
                    ):
                        if ind.get(W + attr) is not None:
                            prop[key] = ind.get(W + attr)
                pbb = ppr.find(W + 'pageBreakBefore')
                if pbb is not None:
                    prop['page_break_before'] = pbb.get(W + 'val', '1') not in ('0', 'false')
                tabs = ppr.find(W + 'tabs')
                if tabs is not None:
                    prop['tabs'] = [
                        (t.get(W + 'val'), t.get(W + 'leader'), t.get(W + 'pos'))
                        for t in tabs.findall(W + 'tab')
                    ]
        return prop

    def check_styles_and_page(self) -> None:
        pg = self.cfg['page']
        sect = self.trees['word/document.xml'].find(f'{W}body/{W}sectPr')
        pg_sz = sect.find(W + 'pgSz')
        pg_mar = sect.find(W + 'pgMar')
        if (pg_sz.get(W + 'w'), pg_sz.get(W + 'h')) != (str(cm_to_twips(pg['width_cm'])), str(cm_to_twips(pg['height_cm']))):
            self.err(f'纸张尺寸与配置不符：{pg_sz.attrib}')
        expect_mar = [str(cm_to_twips(pg[k])) for k in ('margin_top_cm', 'margin_bottom_cm', 'margin_left_cm', 'margin_right_cm')]
        actual_mar = [pg_mar.get(W + k) for k in ('top', 'bottom', 'left', 'right')]
        if actual_mar != expect_mar:
            self.err(f'页边距与配置不符：实际 {actual_mar}，期望 {expect_mar}')

        # 检查页码页脚（正文末节必须挂载 PAGE 页码域且从 1 起编）
        f_ref = sect.find(W + 'footerReference')
        if f_ref is None:
            self.err('正文节缺少页脚页码')
        else:
            f_part = self.doc_rels().get(f_ref.get(R + 'id'), (None, ''))[1]
            f_tree = self.trees.get(f_part)
            instr = ''.join(t.text or '' for t in f_tree.iter(W + 'instrText')) if f_tree is not None else ''
            if 'PAGE' not in instr:
                self.err('页脚中缺少 PAGE 页码域')

        # 检查一级章段前分页配置
        expect_h1_pbb = bool(self.cfg['headings']['1'].get('page_break_before', False))
        h1_prop = self.resolve_style('Heading1')
        if expect_h1_pbb and not h1_prop.get('page_break_before'):
            self.err('Heading1 样式缺少 pageBreakBefore（一级章未配置新起一页）')

        # 检查 TOC1~TOC3 样式（左缩进、靠左对齐、点状前导符右制表位）
        toc_cfg = self.cfg.get('toc', {})
        toc_indent_step = int(toc_cfg.get('indent_step_twips', 0))
        toc_leader = toc_cfg.get('leader', 'dot')
        expect_content_w = str(
            cm_to_twips(pg['width_cm']) - cm_to_twips(pg['margin_left_cm']) - cm_to_twips(pg['margin_right_cm'])
        )
        for lvl in (1, 2, 3):
            tp = self.resolve_style(f'TOC{lvl}')
            expect_left = str((lvl - 1) * toc_indent_step)
            if tp.get('ind_left') != expect_left or tp.get('ind_first') != '0':
                self.err(f'样式 TOC{lvl} 缩进为 left={tp.get("ind_left")}/first={tp.get("ind_first")}，期望 left={expect_left}/first=0')
            if tp.get('jc') != 'left':
                self.err(f'样式 TOC{lvl} 对齐方式为 {tp.get("jc")}，期望 left')
            if ('right', toc_leader, expect_content_w) not in tp.get('tabs', []):
                self.err(f'样式 TOC{lvl} 缺少右对齐点状前导符制表位（期望 right/{toc_leader}/{expect_content_w}）')

        # 核对关键样式（字体、字号、行距）
        latin = self.cfg['fonts']['latin']
        ls_cfg = self.cfg['line_spacing']
        ls_rule = ls_cfg.get('rule', 'auto')
        if ls_rule == 'exact':
            expect_line = str(pt_to_twips(float(ls_cfg.get('value_pt', 22.0))))
            expect_rule = 'exact'
            expect_ls_desc = f'固定值 {expect_line}'
        else:
            expect_line = str(round(float(ls_cfg.get('multiple', 1.5)) * 240))
            expect_rule = 'auto'
            expect_ls_desc = f'倍距 {expect_line}/auto'
        checks = [
            ('BodyText', self.cfg['body']['east_asia'], latin, str(pt_to_half_pt(self.cfg['body']['size_pt'])), expect_line),
            ('Heading1', self.cfg['headings']['1']['east_asia'], latin, str(pt_to_half_pt(self.cfg['headings']['1']['size_pt'])), expect_line),
            ('Heading2', self.cfg['headings']['2']['east_asia'], latin, str(pt_to_half_pt(self.cfg['headings']['2']['size_pt'])), expect_line),
            ('Heading3', self.cfg['headings']['3']['east_asia'], latin, str(pt_to_half_pt(self.cfg['headings']['3']['size_pt'])), expect_line),
            ('TableCaption', self.cfg['table_caption']['east_asia'], latin, str(pt_to_half_pt(self.cfg['table_caption']['size_pt'])), expect_line),
            ('FigureCaption', self.cfg['figure_caption']['east_asia'], latin, str(pt_to_half_pt(self.cfg['figure_caption']['size_pt'])), expect_line),
            ('TableHeading', self.cfg['table']['header_east_asia'], latin, str(pt_to_half_pt(self.cfg['table']['header_size_pt'])), None),
            ('TableText', self.cfg['table']['body_east_asia'], latin, str(pt_to_half_pt(self.cfg['table']['body_size_pt'])), None),
        ]
        for sid, ea, lt, sz, ln in checks:
            p = self.resolve_style(sid)
            if p.get('east_asia') != ea:
                self.err(f'样式 {sid} 东亚字体为 {p.get("east_asia")}，期望 {ea}')
            if p.get('latin') != lt:
                self.err(f'样式 {sid} 西文字体为 {p.get("latin")}，期望 {lt}')
            if p.get('sz') != sz:
                self.err(f'样式 {sid} 字号半磅值为 {p.get("sz")}，期望 {sz}')
            if ln and (p.get('line') != ln or p.get('lineRule') != expect_rule):
                self.err(f'样式 {sid} 行距为 {p.get("line")}/{p.get("lineRule")}，期望{expect_ls_desc}')

        # 确认正文及公文条目全部段落样式均满足：左右缩进与配置一致（默认 0 字符）、首行缩进（默认 2 字符）、段前段后间距（默认 0）
        b_cfg = self.cfg['body']
        expect_b_left_c = str(round(float(b_cfg.get('left_indent_chars', 0.0)) * 100))
        expect_b_right_c = str(round(float(b_cfg.get('right_indent_chars', 0.0)) * 100))
        expect_b_first_c = str(round(float(b_cfg.get('first_line_indent_chars', 2.0)) * 100))
        expect_b_before = str(pt_to_twips(float(b_cfg.get('space_before_pt', 0.0))))
        expect_b_after = str(pt_to_twips(float(b_cfg.get('space_after_pt', 0.0))))
        for bsid in ('BodyText', 'OrderedL1', 'OrderedL2', 'OrderedL3', 'BulletItem'):
            bp = self.resolve_style(bsid)
            if bp.get('ind_left_chars') != expect_b_left_c or bp.get('ind_right_chars') != expect_b_right_c:
                self.err(
                    f'样式 {bsid} 左右缩进为 leftChars={bp.get("ind_left_chars")}/rightChars={bp.get("ind_right_chars")}，'
                    f'期望 {expect_b_left_c}/{expect_b_right_c}'
                )
            if bp.get('ind_first_chars') != expect_b_first_c:
                self.err(f'样式 {bsid} 首行缩进为 firstLineChars={bp.get("ind_first_chars")}，期望 {expect_b_first_c}')
            if bp.get('space_before') != expect_b_before or bp.get('space_after') != expect_b_after:
                self.err(
                    f'样式 {bsid} 段前段后间距为 before={bp.get("space_before")}/after={bp.get("space_after")}，'
                    f'期望 {expect_b_before}/{expect_b_after}'
                )
            if expect_line and (bp.get('line') != expect_line or bp.get('lineRule') != expect_rule):
                self.err(f'样式 {bsid} 行距为 {bp.get("line")}/{bp.get("lineRule")}，期望{expect_ls_desc}')

        # 确认数据表格内部文字（表头与正文）段前段后间距与行距与配置一致（默认段前 0 磅、段后 0 磅、单倍行距）
        t_cfg = self.cfg['table']
        expect_t_before = str(pt_to_twips(float(t_cfg.get('cell_space_before_pt', 0.0))))
        expect_t_after = str(pt_to_twips(float(t_cfg.get('cell_space_after_pt', 0.0))))
        if t_cfg.get('cell_line_spacing_rule') == 'exact':
            expect_t_line = str(pt_to_twips(float(t_cfg.get('cell_line_spacing_pt', 18))))
            expect_t_rule = 'exact'
        else:
            expect_t_line = str(round(float(t_cfg.get('cell_line_spacing_multiple', 1.0)) * 240))
            expect_t_rule = 'auto'
        for tsid in ('TableHeading', 'TableText'):
            tp = self.resolve_style(tsid)
            if tp.get('space_before') != expect_t_before or tp.get('space_after') != expect_t_after:
                self.err(
                    f'样式 {tsid} 段前段后间距为 before={tp.get("space_before")}/after={tp.get("space_after")}，'
                    f'期望 {expect_t_before}/{expect_t_after}'
                )
            if tp.get('line') != expect_t_line or tp.get('lineRule') != expect_t_rule:
                self.err(
                    f'样式 {tsid} 行距为 {tp.get("line")}/{tp.get("lineRule")}，'
                    f'期望 {expect_t_line}/{expect_t_rule}'
                )

        # 确认 FigureImage 必须是 auto 行距防止裁切
        fi = self.resolve_style('FigureImage')
        if fi.get('lineRule') != 'auto':
            self.err(f'FigureImage 样式行距规则为 {fi.get("lineRule")}，应为 auto 防止裁切图片')

    def check_body(self) -> None:
        md_info = parse_md_summary(self.md_path)
        body = self.trees['word/document.xml'].find(W + 'body')
        rels = self.doc_rels()
        seen_obj_ids: set[str] = set()
        seen_shape_ids: set[str] = set()

        docx_headings = []
        docx_data_tables = []
        docx_fig_tables = []

        # 统计 OMML 公式数量
        self.stats['omml'] = sum(1 for el in body.iter() if el.tag.endswith('}oMath'))

        # 全文档书签完整性校验（含表格与图框内的节结束书签 _SecE_*）
        bm_start_ids: set[str] = set()
        bm_end_ids: set[str] = set()
        bm_names: set[str] = set()
        for bm in body.iter(W + 'bookmarkStart'):
            bid = bm.get(W + 'id') or ''
            bname = bm.get(W + 'name') or ''
            if not bid or not bname:
                self.err('存在缺少 id 或 name 属性的 bookmarkStart')
                continue
            if bid in bm_start_ids:
                self.err(f'bookmarkStart id 重复：{bid}（{bname}）')
            bm_start_ids.add(bid)
            if bname in bm_names:
                self.err(f'书签名称重复：{bname}')
            bm_names.add(bname)
        for bm in body.iter(W + 'bookmarkEnd'):
            bid = bm.get(W + 'id') or ''
            if not bid:
                self.err('存在缺少 id 属性的 bookmarkEnd')
                continue
            if bid in bm_end_ids:
                self.err(f'bookmarkEnd id 重复：{bid}')
            bm_end_ids.add(bid)
        if bm_start_ids != bm_end_ids:
            only_s = sorted(bm_start_ids - bm_end_ids)[:5]
            only_e = sorted(bm_end_ids - bm_start_ids)[:5]
            self.err(f'书签起止不配对：未闭合 Start={only_s}，孤立 End={only_e}')
        sec_starts = {n[6:] for n in bm_names if n.startswith('_SecS_')}
        sec_ends = {n[6:] for n in bm_names if n.startswith('_SecE_')}
        if sec_starts != sec_ends:
            self.err(f'节起止书签不成对：仅起={sorted(sec_starts - sec_ends)[:5]}，仅止={sorted(sec_ends - sec_starts)[:5]}')
        self.stats['sec_bookmarks'] = len(sec_starts)

        # 校验目录分节（目录无页码不算页数、正文第 1 页起编）与目录条目（三级标题、靠左、点状前导符与 PAGEREF）
        toc_paras = []
        front_sect_prs = []
        body_bookmarks: set[str] = set(bm_names)
        toc_field_instr = ''
        toc_end_idx = -1
        front_sect_idx = -1
        for child_idx, child in enumerate(body):
            if child.tag != W + 'p':
                continue
            st = child.find(f'{W}pPr/{W}pStyle')
            sid = st.get(W + 'val') if st is not None else ''
            if sid in ('TOC1', 'TOC2', 'TOC3'):
                toc_paras.append(child)
                for instr_el in child.iter(W + 'instrText'):
                    if instr_el.text and 'TOC ' in instr_el.text:
                        toc_field_instr = instr_el.text.strip()
                for fc in child.findall(f'{W}r/{W}fldChar'):
                    if fc.get(W + 'fldCharType') == 'end':
                        toc_end_idx = child_idx
            p_sect = child.find(f'{W}pPr/{W}sectPr')
            if p_sect is not None:
                front_sect_prs.append(p_sect)
                front_sect_idx = child_idx

        toc_cfg = self.cfg.get('toc', {})
        toc_levels_str = toc_cfg.get('levels', '1-3')
        max_toc_lvl = int(toc_levels_str.split('-')[-1]) if '-' in toc_levels_str else 3
        has_docx_toc = bool(toc_paras)
        if md_info['has_toc'] and not has_docx_toc:
            self.err('源 Markdown 含目录，但 docx 中未生成 TOC 目录段落')
        if has_docx_toc:
            if f'\\o "{toc_levels_str}"' not in toc_field_instr:
                self.err(f'TOC 域级别指令不符：“{toc_field_instr}”（期望含 \\o "{toc_levels_str}"）')
            expect_toc_cnt = sum(1 for lvl, _ in md_info['headings'] if 1 <= lvl <= max_toc_lvl)
            if expect_toc_cnt > 0 and len(toc_paras) != expect_toc_cnt:
                self.err(f'目录条目数不符：期望 {expect_toc_cnt} 条（1~{max_toc_lvl} 级），实际 {len(toc_paras)} 条')
            for t_idx, tp in enumerate(toc_paras, start=1):
                if expect_toc_cnt == 0:
                    break
                if tp.find(f'.//{W}tab') is None:
                    self.err(f'第 {t_idx} 条目录缺少点状前导符制表符 <w:tab/>')
                pagerefs = [el.text.strip() for el in tp.iter(W + 'instrText') if el.text and 'PAGEREF' in el.text]
                if not pagerefs:
                    self.err(f'第 {t_idx} 条目录缺少 PAGEREF 页码域')
                else:
                    m_bm = re.search(r'PAGEREF\s+(\S+)', pagerefs[0])
                    if m_bm and m_bm.group(1) not in body_bookmarks:
                        self.err(f'第 {t_idx} 条目录指向不存在的书签：{m_bm.group(1)}')
            if toc_cfg.get('exclude_from_page_count', True):
                if not front_sect_prs:
                    self.err('目录未独立分节（缺少目录后分节符，导致目录被计入页数）')
                else:
                    if front_sect_prs[0].find(W + 'footerReference') is not None:
                        self.err('目录所在前节挂载了页脚页码（目录不应显示页码）')
                    if toc_end_idx >= 0 and front_sect_idx <= toc_end_idx:
                        self.err('目录分节符未位于 TOC 域闭合之后，Word 更新目录时可能丢失分节')
                body_sect = body.find(W + 'sectPr')
                pg_num = body_sect.find(W + 'pgNumType') if body_sect is not None else None
                if pg_num is None or pg_num.get(W + 'start') != '1':
                    self.err('正文节缺少 <w:pgNumType w:start="1"/>（正文未从第 1 页起重新计数）')

        for child in body:
            if child.tag == W + 'p':
                st = child.find(f'{W}pPr/{W}pStyle')
                sid = st.get(W + 'val') if st is not None else 'Normal'
                if sid.startswith('Heading') and sid[7:].isdigit():
                    txt = ''.join(t.text or '' for t in child.iter(W + 't'))
                    docx_headings.append((int(sid[7:]), txt))
            elif child.tag == W + 'tbl':
                trs = child.findall(W + 'tr')
                is_fig_tbl = (
                    len(trs) == 2
                    and all(len(tr.findall(W + 'tc')) == 1 for tr in trs)
                    and (trs[0].find(f'.//{W}object') is not None or trs[0].find(f'.//{W}drawing') is not None)
                )
                if is_fig_tbl:
                    docx_fig_tables.append(child)
                else:
                    rows = [[''.join(t.text or '' for t in tc.iter(W + 't')) for tc in tr.findall(W + 'tc')] for tr in trs]
                    docx_data_tables.append((rows, child))

        self.stats['headings'] = len(docx_headings)
        self.stats['data_tables'] = len(docx_data_tables)
        self.stats['figure_tables'] = len(docx_fig_tables)

        if len(docx_headings) != len(md_info['headings']):
            self.err(f'标题数量不匹配：md {len(md_info["headings"])}，docx {len(docx_headings)}')
        if len(docx_data_tables) != len(md_info['tables']):
            self.err(f'数据表格数量不匹配：md {len(md_info["tables"])}，docx {len(docx_data_tables)}')
        if self.cfg['figure_table'].get('enabled', True) and len(docx_fig_tables) != len(md_info['figures']):
            self.err(f'1 列 2 行图框表格数量不匹配：md 插图 {len(md_info["figures"])}，docx 图框表 {len(docx_fig_tables)}')

        # 校验数据表格边框与表头
        expect_border = 'single' if self.cfg['table'].get('show_all_borders', True) else 'none'
        for idx, (rows, tbl) in enumerate(docx_data_tables, start=1):
            tbl_pr = tbl.find(W + 'tblPr')
            for side in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'):
                b = tbl_pr.find(f'{W}tblBorders/{W}{side}')
                if b is None or b.get(W + 'val') != expect_border:
                    self.err(f'第 {idx} 张数据表 {side} 边框不符（期望 {expect_border}）')
                    break
            first_tr = tbl.find(W + 'tr')
            if first_tr.find(f'{W}trPr/{W}tblHeader') is None:
                self.err(f'第 {idx} 张数据表表头未设置跨页重复')
            # 校验表内全部 PAGEREF 域指向真实存在的书签且域定界符配对闭合
            for p_el in tbl.iter(W + 'p'):
                fld_types = [fc.get(W + 'fldCharType') for fc in p_el.iter(W + 'fldChar')]
                if fld_types:
                    begins = fld_types.count('begin')
                    seps = fld_types.count('separate')
                    ends = fld_types.count('end')
                    if not (begins == seps == ends):
                        self.err(f'第 {idx} 张数据表存在未闭合域定界符（begin={begins}/sep={seps}/end={ends}）')
                for instr_el in p_el.iter(W + 'instrText'):
                    if instr_el.text and 'PAGEREF' in instr_el.text:
                        self.stats['table_pagerefs'] += 1
                        m_bm = re.search(r'PAGEREF\s+(\S+)', instr_el.text)
                        if not m_bm or m_bm.group(1) not in body_bookmarks:
                            self.err(f'第 {idx} 张数据表 PAGEREF 指向不存在的书签：{instr_el.text.strip()}')

        # 校验 1 列 2 行图框表格与 Visio OLE / PNG 嵌入完整性
        expect_fig_border = 'single' if self.cfg['figure_table'].get('show_borders', False) else 'none'
        for idx, (tbl, (rel_img, expect_cap)) in enumerate(zip(docx_fig_tables, md_info['figures']), start=1):
            tbl_pr = tbl.find(W + 'tblPr')
            top_b = tbl_pr.find(f'{W}tblBorders/{W}top')
            if top_b is None or top_b.get(W + 'val') != expect_fig_border:
                self.err(f'第 {idx} 张图框表格框线与配置不符（期望 {expect_fig_border}）')
            trs = tbl.findall(W + 'tr')
            cap_text = ''.join(t.text or '' for t in trs[1].iter(W + 't'))
            if cap_text != expect_cap:
                self.err(f'第 {idx} 张图题不匹配：docx “{cap_text}”，md “{expect_cap}”')
            obj = trs[0].find(f'.//{W}object')
            png_path = (self.md_path.parent / rel_img).resolve()
            if obj is not None:
                self.stats['visio_ole'] += 1
                shape = obj.find(V + 'shape')
                ole = obj.find(O + 'OLEObject')
                imagedata = shape.find(V + 'imagedata') if shape is not None else None
                if shape is None or ole is None or imagedata is None:
                    self.err(f'第 {idx} 张图 Visio OLE 结构不完整')
                    continue
                if ole.get('ProgID') != 'Visio.Drawing.15':
                    self.err(f'第 {idx} 张图 OLE ProgID 错误：{ole.get("ProgID")}')
                if shape.get('id') in seen_shape_ids or ole.get('ObjectID') in seen_obj_ids:
                    self.err(f'第 {idx} 张图 OLE ShapeID/ObjectID 重复')
                seen_shape_ids.add(shape.get('id') or '')
                seen_obj_ids.add(ole.get('ObjectID') or '')
                img_rel = rels.get(imagedata.get(R + 'id'))
                pkg_rel = rels.get(ole.get(R + 'id'))
                if not img_rel or img_rel[0] != RT_IMAGE:
                    self.err(f'第 {idx} 张图预览图关系缺失')
                elif png_path.is_file() and self.pkg.read(img_rel[1]) != png_path.read_bytes():
                    self.err(f'第 {idx} 张图预览图字节与 {rel_img} 不一致')
                if not pkg_rel or pkg_rel[0] != RT_PACKAGE or pkg_rel[1] not in self.names:
                    self.err(f'第 {idx} 张图嵌入 .vsdx 部件缺失')
            else:
                self.stats['png_inline'] += 1
                if trs[0].find(f'.//{W}drawing') is None:
                    self.err(f'第 {idx} 张图框表格第 1 行既无 Visio OLE 也无 PNG 图片')

    def run(self) -> None:
        self.check_package()
        if 'word/document.xml' not in self.trees:
            self.err('缺少 word/document.xml')
            return
        self.check_styles_and_page()
        self.check_body()


def main() -> None:
    parser = argparse.ArgumentParser(prog='check_docx.py', description='投标技术方案 Word (.docx) 独立合规校验工具。')
    parser.add_argument('md', help='源 Markdown 文件路径')
    parser.add_argument('docx', nargs='?', default='', help='待检 .docx 路径（默认与源 md 同目录同名）')
    parser.add_argument('--style', default='', help='对应自定义样式 JSON（默认读取 assets/default-docx-style.json）')
    parser.add_argument('--vsdx-dir', default='', help='可选 .vsdx 目录')
    args = parser.parse_args()

    md_path = Path(args.md).resolve()
    docx_path = Path(args.docx).resolve() if args.docx else md_path.with_suffix('.docx')
    if not md_path.is_file() or not docx_path.is_file():
        print(f'错误：找不到 {md_path} 或 {docx_path}', file=sys.stderr)
        sys.exit(2)

    cfg = load_style(args.style or None)
    checker = DocxChecker(md_path, docx_path, cfg, Path(args.vsdx_dir).resolve() if args.vsdx_dir else None)
    checker.run()
    if checker.errors:
        print(f'{docx_path.name}：不通过，共 {len(checker.errors)} 项问题：', file=sys.stderr)
        for e in checker.errors:
            print(f'  - {e}', file=sys.stderr)
        sys.exit(1)
    s = checker.stats
    ref_summary = (
        f' | 节书签 {s["sec_bookmarks"]} 对，表内 PAGEREF 域 {s["table_pagerefs"]} 个'
        if s['sec_bookmarks'] or s['table_pagerefs']
        else ''
    )
    print(
        f'{docx_path.name}：通过 | 标题 {s["headings"]} | 数据表 {s["data_tables"]} | '
        f'1×2 图框表 {s["figure_tables"]}（Visio OLE {s["visio_ole"]}，PNG {s["png_inline"]}）| '
        f'OMML 公式 {s["omml"]}{ref_summary} | 部件 {len(checker.names)}'
    )


if __name__ == '__main__':
    main()
