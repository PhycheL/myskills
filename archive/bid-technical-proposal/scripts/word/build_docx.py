#!/usr/bin/env python3
r"""将投标技术方案 Markdown 转为可配置版式的 Word (.docx)。

核心能力：
1. 样式完全由 JSON 配置文件驱动：默认加载 <skill>/assets/default-docx-style.json，用户提供自定义格式时
   通过 --style <custom.json> 覆盖，无须改代码。
2. 完整落实投标书默认版式：
   - A4，页边距上 2.5 cm / 下 2.5 cm / 左 2 cm / 右 2 cm；
   - 正文宋体小四、一至三级标题黑体小四、英文与数字 Times New Roman、全文 1.5 倍行距；
   - 页码宋体五号居中；
   - 表题目在表上方居中（黑体小四号），与表格同页；
   - 数据表格展示全部框线，表头黑体五号居中且跨页重复，表内正文宋体五号，行不跨页断开；
   - 全部插图放入 1 列 2 行特制表格中：第 1 行放图居中（自动单倍行距防止自定义固定行距裁切图片），
     第 2 行放图题目居中（黑体小四号），两行绑定防拆页，默认隐藏图框表格框线（可经 JSON 开启）。
3. Visio OLE / PNG 智能双模式嵌入（--embed-mode auto|visio|png）：
   - auto（默认）：图片存在同名 .vsdx 时嵌入可双击编辑的 Visio OLE 对象（Visio.Drawing.15 + PNG 预览图）；
     界面原型截图（ui-*.png）或无对应 .vsdx 时自动嵌入高分辨率 PNG 图片；
   - visio：要求每张非原型图都必须有同名 .vsdx；
   - png：一律嵌入高分辨率 PNG。
4. LaTeX 公式原生可编辑 Word Office Math（OMML）转换（整合自 patent-disclosure-skill/math_to_omml.py）：
   支持块级 $$...$$ / \[...\] 与行内 $...$ / \(...\)；未装 latex2mathml 或个别式转译失败时保留原文并统计汇报。
5. 灵活文档结构：自动识别带总标题（# 方案名 + ## 1 概述）或直接以章开篇（# 1 概述）；支持公文三级编号
   （1. / （1） / a.）、Markdown 表格与可选 ## 目录 Word 目录域。

用法：
  python3 build_docx.py <文档.md> [-o 输出.docx] [--style style.json] [--vsdx-dir vsdx] [--embed-mode auto|visio|png]
"""
from __future__ import annotations

import argparse
import copy
import json
import re
import struct
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from xml.sax.saxutils import escape

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.opc.packuri import PackURI
from docx.opc.part import Part
from docx.oxml import parse_xml
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, Twips

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    from math_to_omml import try_latex_to_omml
except ImportError:
    try_latex_to_omml = None

W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
V_NS = 'urn:schemas-microsoft-com:vml'
O_NS = 'urn:schemas-microsoft-com:office:office'
NS_DECL = f'xmlns:w="{W_NS}" xmlns:r="{R_NS}" xmlns:v="{V_NS}" xmlns:o="{O_NS}"'
VISIO_NS = '{http://schemas.microsoft.com/office/visio/2012/main}'
VISIO_PROG_ID = 'Visio.Drawing.15'
VISIO_CONTENT_TYPE = 'application/vnd.ms-visio.drawing'
RT_STYLES_WITH_EFFECTS = 'http://schemas.openxmlformats.org/officeDocument/2007/relationships/stylesWithEffects'

DEFAULT_STYLE_PATH = Path(__file__).resolve().parents[2] / 'assets' / 'default-docx-style.json'

HEADING_RE = re.compile(r'^(#{1,6})\s+(.+?)\s*$')
SECTION_NUM_HEADING_RE = re.compile(r'^(\d+(?:\.\d+)*)\s+\S')
SECTION_REF_RE = re.compile(r'(\d+(?:\.\d+)*)\s*节')
IMAGE_RE = re.compile(r'^!\[([^\]]*)\]\(([^)]+)\)\s*$')
TABLE_CAPTION_RE = re.compile(r'^表\s*(?:\d+-\d+|\d+)\s+\S')
TABLE_SEP_RE = re.compile(r'^:?-{3,}:?$')
CELL_BR_RE = re.compile(r'<br\s*/?>', re.IGNORECASE)
ORDERED_L1_RE = re.compile(r'^(\d+)\.\s+(.+)$')
BOLD_ORDERED_L1_RE = re.compile(r'^\*\*(\d+)\.\s+([^*]+)\*\*$')
ORDERED_L2_RE = re.compile(r'^(\s*)（(\d+)）(.*)$')
ORDERED_L3_RE = re.compile(r'^(\s*)([a-z])\.\s+(.+)$')
BULLET_RE = re.compile(r'^(\s*)[-*+]\s+(.+)$')
INLINE_TOKEN_RE = re.compile(
    r'(\*\*[^*]+?\*\*|(?<!\$)\$(?!\$)(?:\\.|[^$\n])+?\$(?!\$)|\\\((?:\\.|[^)\n])+?\\\))'
)


def cm_to_twips(cm: float) -> int:
    return round(cm / 2.54 * 1440)


def pt_to_half_pt(pt: float) -> int:
    return round(pt * 2)


def pt_to_twips(pt: float) -> int:
    return round(pt * 20)


def deep_merge(base: dict, override: dict) -> dict:
    result = copy.deepcopy(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(result.get(k), dict):
            result[k] = deep_merge(result[k], v)
        else:
            result[k] = copy.deepcopy(v)
    return result


def load_style(custom_path: str | None) -> dict:
    base = json.loads(DEFAULT_STYLE_PATH.read_text(encoding='utf-8'))
    if custom_path:
        override = json.loads(Path(custom_path).read_text(encoding='utf-8'))
        base = deep_merge(base, override)
    return base


def line_spacing_xml(cfg: dict, space_before_pt: float = 0.0, space_after_pt: float = 0.0) -> str:
    ls = cfg['line_spacing']
    rule = ls.get('rule', 'auto')
    if rule == 'exact':
        line_val = pt_to_twips(float(ls.get('value_pt', 22.0)))
        line_attr = f'w:line="{line_val}" w:lineRule="exact"'
    else:
        mult = float(ls.get('multiple', 1.5))
        line_attr = f'w:line="{round(mult * 240)}" w:lineRule="auto"'
    return (
        f'<w:spacing w:before="{pt_to_twips(space_before_pt)}" '
        f'w:after="{pt_to_twips(space_after_pt)}" '
        f'w:beforeAutospacing="0" w:afterAutospacing="0" {line_attr}/>'
    )


def rpr_xml(east_asia: str, latin: str, size_pt: float, bold: bool = False, no_underline: bool = False) -> str:
    sz = pt_to_half_pt(size_pt)
    bold_xml = '<w:b/><w:bCs/>' if bold else '<w:b w:val="0"/><w:bCs w:val="0"/>'
    u_xml = '<w:u w:val="none"/>' if no_underline else ''
    return (
        f'<w:rPr {NS_DECL}>'
        f'<w:rFonts w:ascii="{latin}" w:hAnsi="{latin}" w:eastAsia="{east_asia}" w:cs="{latin}" w:hint="eastAsia"/>'
        f'{bold_xml}<w:i w:val="0"/><w:iCs w:val="0"/><w:color w:val="000000"/>'
        f'<w:sz w:val="{sz}"/><w:szCs w:val="{sz}"/>{u_xml}</w:rPr>'
    )


def set_style(styles, style_id: str, name: str, ppr_inner: str, rpr: str | None, based_on: str | None = 'Normal', builtin: bool = False):
    style = styles.find(f'w:style[@w:styleId="{style_id}"]', {'w': W_NS})
    if style is None:
        base_xml = f'<w:basedOn w:val="{based_on}"/>' if based_on else ''
        if builtin:
            style = parse_xml(
                f'<w:style {NS_DECL} w:type="paragraph" w:styleId="{style_id}">'
                f'<w:name w:val="{name}"/>{base_xml}<w:next w:val="Normal"/>'
                f'<w:uiPriority w:val="39"/><w:unhideWhenUsed/></w:style>'
            )
        else:
            style = parse_xml(
                f'<w:style {NS_DECL} w:type="paragraph" w:customStyle="1" w:styleId="{style_id}">'
                f'<w:name w:val="{name}"/>{base_xml}<w:qFormat/></w:style>'
            )
        styles.append(style)
    for tag in ('w:pPr', 'w:rPr'):
        for old in style.findall(qn(tag)):
            style.remove(old)
    style.append(parse_xml(f'<w:pPr {NS_DECL}>{ppr_inner}</w:pPr>'))
    if rpr is not None:
        style.append(parse_xml(rpr))


def setup_styles(document: Document, cfg: dict, content_w_twips: int) -> None:
    styles = document.styles.element
    for fonts in styles.iter(qn('w:rFonts')):
        for attr in ('w:asciiTheme', 'w:hAnsiTheme', 'w:eastAsiaTheme', 'w:cstheme'):
            if fonts.get(qn(attr)) is not None:
                del fonts.attrib[qn(attr)]

    latin = cfg['fonts']['latin']
    body_cfg = cfg['body']
    body_sz = pt_to_half_pt(body_cfg['size_pt'])

    defaults = styles.find(qn('w:docDefaults'))
    rpr_def = defaults.find(qn('w:rPrDefault'))
    if rpr_def.find(qn('w:rPr')) is not None:
        rpr_def.remove(rpr_def.find(qn('w:rPr')))
    rpr_def.append(parse_xml(
        f'<w:rPr {NS_DECL}>'
        f'<w:rFonts w:ascii="{latin}" w:hAnsi="{latin}" w:eastAsia="{body_cfg["east_asia"]}" w:cs="{latin}" w:hint="eastAsia"/>'
        f'<w:sz w:val="{body_sz}"/><w:szCs w:val="{body_sz}"/>'
        '<w:lang w:val="en-US" w:eastAsia="zh-CN" w:bidi="ar-SA"/></w:rPr>'
    ))
    ppr_def = defaults.find(qn('w:pPrDefault'))
    if ppr_def.find(qn('w:pPr')) is not None:
        ppr_def.remove(ppr_def.find(qn('w:pPr')))
    ppr_def.append(parse_xml(f'<w:pPr {NS_DECL}>{line_spacing_xml(cfg, 0, 0)}</w:pPr>'))

    # Normal & BodyText（正文所有段落：左右缩进均为 0 字符、首行缩进 2 字符、段前段后间距均为 0）
    body_sp_xml = line_spacing_xml(cfg, body_cfg['space_before_pt'], body_cfg['space_after_pt'])
    zero_ind_xml = '<w:ind w:left="0" w:leftChars="0" w:right="0" w:rightChars="0" w:firstLine="0" w:firstLineChars="0"/>'
    set_style(
        styles, 'Normal', 'Normal',
        f'{body_sp_xml}<w:jc w:val="{body_cfg["align"]}"/>{zero_ind_xml}',
        rpr_xml(body_cfg['east_asia'], latin, body_cfg['size_pt'], body_cfg['bold']),
        based_on=None,
    )
    left_chars = round(float(body_cfg.get('left_indent_chars', 0.0)) * 100)
    left_twips = round(float(body_cfg.get('left_indent_chars', 0.0)) * float(body_cfg['size_pt']) * 20)
    right_chars = round(float(body_cfg.get('right_indent_chars', 0.0)) * 100)
    right_twips = round(float(body_cfg.get('right_indent_chars', 0.0)) * float(body_cfg['size_pt']) * 20)
    indent_chars = round(float(body_cfg.get('first_line_indent_chars', 2.0)) * 100)
    indent_twips = round(float(body_cfg.get('first_line_indent_chars', 2.0)) * float(body_cfg['size_pt']) * 20)
    body_ind_xml = (
        f'<w:ind w:left="{left_twips}" w:leftChars="{left_chars}" '
        f'w:right="{right_twips}" w:rightChars="{right_chars}" '
        f'w:firstLine="{indent_twips}" w:firstLineChars="{indent_chars}"/>'
    )
    body_ppr_xml = f'{body_sp_xml}<w:jc w:val="{body_cfg["align"]}"/>{body_ind_xml}'
    set_style(styles, 'BodyText', 'Body Text', body_ppr_xml, None)

    # Doc Title
    t_cfg = cfg['doc_title']
    set_style(
        styles, 'Title', 'Title',
        f'{line_spacing_xml(cfg, t_cfg["space_before_pt"], t_cfg["space_after_pt"])}<w:jc w:val="{t_cfg["align"]}"/>{zero_ind_xml}',
        rpr_xml(t_cfg['east_asia'], latin, t_cfg['size_pt'], t_cfg['bold']),
    )

    # Headings 1..6
    for lvl in range(1, 7):
        h_cfg = cfg['headings'].get(str(lvl), cfg['headings']['3'])
        pb_xml = '<w:pageBreakBefore/>' if h_cfg.get('page_break_before') else ''
        set_style(
            styles,
            f'Heading{lvl}',
            f'heading {lvl}',
            f'<w:keepNext/><w:keepLines/>{pb_xml}'
            f'{line_spacing_xml(cfg, h_cfg["space_before_pt"], h_cfg["space_after_pt"])}'
            f'<w:jc w:val="left"/>{zero_ind_xml}<w:outlineLvl w:val="{lvl - 1}"/>',
            rpr_xml(h_cfg['east_asia'], latin, h_cfg['size_pt'], h_cfg['bold']),
            builtin=True,
        )

    # Front / TOC Heading
    h1_cfg = cfg['headings']['1']
    set_style(
        styles, 'TOCHeading', 'TOC Heading',
        f'<w:keepNext/><w:keepLines/>{line_spacing_xml(cfg, 6, 6)}<w:jc w:val="center"/>{zero_ind_xml}<w:outlineLvl w:val="9"/>',
        rpr_xml(h1_cfg['east_asia'], latin, h1_cfg['size_pt'], True),
        based_on='Normal',
    )
    toc_cfg = cfg.get('toc', {})
    toc_leader = toc_cfg.get('leader', 'dot')
    toc_indent_step = int(toc_cfg.get('indent_step_twips', 0))
    toc_ea = toc_cfg.get('east_asia', body_cfg['east_asia'])
    toc_sz = float(toc_cfg.get('size_pt', body_cfg['size_pt']))
    toc_bold = bool(toc_cfg.get('bold', False))
    toc_tab = f'<w:tabs><w:tab w:val="right" w:leader="{toc_leader}" w:pos="{content_w_twips}"/></w:tabs>'
    toc_rpr = rpr_xml(toc_ea, latin, toc_sz, toc_bold, no_underline=True)
    for toc_lvl in (1, 2, 3):
        left_indent = (toc_lvl - 1) * toc_indent_step
        ind = f'<w:ind w:left="{left_indent}" w:leftChars="0" w:right="0" w:rightChars="0" w:firstLine="0" w:firstLineChars="0"/>'
        set_style(
            styles, f'TOC{toc_lvl}', f'toc {toc_lvl}',
            f'{toc_tab}{line_spacing_xml(cfg, 0, 0)}{ind}<w:jc w:val="left"/>',
            toc_rpr, builtin=True,
        )

    # TableCaption & FigureCaption
    tc_cfg = cfg['table_caption']
    set_style(
        styles, 'TableCaption', '表题',
        f'<w:keepNext/>{line_spacing_xml(cfg, tc_cfg["space_before_pt"], tc_cfg["space_after_pt"])}'
        f'<w:jc w:val="{tc_cfg["align"]}"/><w:ind w:firstLine="0" w:firstLineChars="0"/>',
        rpr_xml(tc_cfg['east_asia'], latin, tc_cfg['size_pt'], tc_cfg['bold']),
    )
    fc_cfg = cfg['figure_caption']
    set_style(
        styles, 'FigureCaption', '图题',
        f'{line_spacing_xml(cfg, fc_cfg["space_before_pt"], fc_cfg["space_after_pt"])}'
        f'<w:jc w:val="{fc_cfg["align"]}"/><w:ind w:firstLine="0" w:firstLineChars="0"/>',
        rpr_xml(fc_cfg['east_asia'], latin, fc_cfg['size_pt'], fc_cfg['bold']),
    )

    # FigureImage（必须单倍自动行距，避免自定义固定行距裁切图片高度！）
    set_style(
        styles, 'FigureImage', '图画框段落',
        '<w:keepNext/><w:spacing w:before="60" w:after="60" w:line="240" w:lineRule="auto"/>'
        '<w:jc w:val="center"/><w:ind w:firstLine="0" w:firstLineChars="0"/>',
        None,
    )

    # 块级公式段落（同样用单倍自动行距防止高分式被自定义固定行距裁切）
    set_style(
        styles, 'MathBlock', '公式段落',
        '<w:spacing w:before="60" w:after="60" w:line="240" w:lineRule="auto"/>'
        '<w:jc w:val="center"/><w:ind w:firstLine="0" w:firstLineChars="0"/>',
        None,
    )

    # 数据表格表头与表内正文样式
    tbl_cfg = cfg['table']
    tbl_before = pt_to_twips(float(tbl_cfg.get('cell_space_before_pt', 0.0)))
    tbl_after = pt_to_twips(float(tbl_cfg.get('cell_space_after_pt', 0.0)))
    if tbl_cfg.get('cell_line_spacing_rule') == 'exact':
        tbl_ls = (
            f'<w:spacing w:before="{tbl_before}" w:after="{tbl_after}" '
            f'w:beforeAutospacing="0" w:afterAutospacing="0" '
            f'w:line="{pt_to_twips(float(tbl_cfg.get("cell_line_spacing_pt", 18)))}" w:lineRule="exact"/>'
        )
    else:
        tbl_ls = (
            f'<w:spacing w:before="{tbl_before}" w:after="{tbl_after}" '
            f'w:beforeAutospacing="0" w:afterAutospacing="0" '
            f'w:line="{round(float(tbl_cfg.get("cell_line_spacing_multiple", 1.0)) * 240)}" w:lineRule="auto"/>'
        )

    set_style(
        styles, 'TableText', '表格文字',
        f'{tbl_ls}<w:jc w:val="{tbl_cfg["body_align"]}"/><w:ind w:firstLine="0" w:firstLineChars="0"/>',
        rpr_xml(tbl_cfg['body_east_asia'], latin, tbl_cfg['body_size_pt'], False),
    )
    set_style(
        styles, 'TableHeading', '表头文字',
        f'<w:keepNext/>{tbl_ls}<w:jc w:val="{tbl_cfg["header_align"]}"/><w:ind w:firstLine="0" w:firstLineChars="0"/>',
        rpr_xml(tbl_cfg['header_east_asia'], latin, tbl_cfg['header_size_pt'], tbl_cfg['header_bold']),
        based_on='TableText',
    )

    # 公文三级有序列表与兼容无序列表：与正文完全统一（左右缩进 0 字符、首行缩进 2 字符、段前段后间距 0、行距与正文配置一致）
    set_style(styles, 'OrderedL1', '公文一级条目', body_ppr_xml, None)
    set_style(styles, 'OrderedL2', '公文二级条目', body_ppr_xml, None)
    set_style(styles, 'OrderedL3', '公文三级条目', body_ppr_xml, None)
    set_style(styles, 'BulletItem', '项目符号条目', body_ppr_xml, None)


def apply_section_layout(section, cfg: dict) -> int:
    pg = cfg['page']
    page_w = cm_to_twips(pg['width_cm'])
    page_h = cm_to_twips(pg['height_cm'])
    m_top = cm_to_twips(pg['margin_top_cm'])
    m_bot = cm_to_twips(pg['margin_bottom_cm'])
    m_left = cm_to_twips(pg['margin_left_cm'])
    m_right = cm_to_twips(pg['margin_right_cm'])
    section.page_width = Twips(page_w)
    section.page_height = Twips(page_h)
    section.top_margin = Twips(m_top)
    section.bottom_margin = Twips(m_bot)
    section.left_margin = Twips(m_left)
    section.right_margin = Twips(m_right)
    section.header_distance = Twips(cm_to_twips(pg.get('header_distance_cm', 1.5)))
    section.footer_distance = Twips(cm_to_twips(pg.get('footer_distance_cm', 1.5)))
    return page_w - m_left - m_right


def insert_sectpr_child_in_order(sect_pr, elem) -> None:
    """按 ECMA-376 CT_SectPr 严格子元素顺序插入（避免 Word 提示修复）。"""
    order = [
        'headerReference', 'footerReference', 'footnotePr', 'endnotePr',
        'type', 'pgSz', 'pgMar', 'paperSrc', 'pgBorders', 'lnNumType',
        'pgNumType', 'cols', 'formProt', 'vAlign', 'noEndnote', 'titlePg',
        'textDirection', 'bidi', 'rtlGutter', 'docGrid', 'printerSettings',
    ]
    tag_local = elem.tag.split('}')[-1]
    for old in list(sect_pr.findall(qn(f'w:{tag_local}'))):
        sect_pr.remove(old)
    target_idx = order.index(tag_local) if tag_local in order else len(order)
    for child in list(sect_pr):
        c_local = child.tag.split('}')[-1]
        c_idx = order.index(c_local) if c_local in order else len(order)
        if c_idx > target_idx:
            child.addprevious(elem)
            return
    sect_pr.append(elem)


def attach_page_number_footer(section, cfg: dict, restart_at_one: bool = False) -> None:
    """为指定节配置页码页脚（宋体五号居中），可选从第 1 页重新计数。"""
    section.footer.is_linked_to_previous = False
    pn_cfg = cfg['page_number']
    latin = cfg['fonts']['latin']
    footer = section.footer.paragraphs[0]
    for ch in list(footer._p):
        if ch.tag != qn('w:pPr'):
            footer._p.remove(ch)
    align_map = {'center': WD_ALIGN_PARAGRAPH.CENTER, 'left': WD_ALIGN_PARAGRAPH.LEFT, 'right': WD_ALIGN_PARAGRAPH.RIGHT}
    footer.alignment = align_map.get(pn_cfg.get('align', 'center'), WD_ALIGN_PARAGRAPH.CENTER)
    footer.paragraph_format.space_before = Pt(0)
    footer.paragraph_format.space_after = Pt(0)
    footer.paragraph_format.line_spacing = 1.0
    pn_sz = pt_to_half_pt(pn_cfg['size_pt'])
    pn_rpr = (
        f'<w:rPr><w:rFonts w:ascii="{latin}" w:hAnsi="{latin}" w:eastAsia="{pn_cfg["east_asia"]}" w:cs="{latin}" w:hint="eastAsia"/>'
        f'<w:color w:val="000000"/><w:sz w:val="{pn_sz}"/><w:szCs w:val="{pn_sz}"/></w:rPr>'
    )
    parts = []
    if pn_cfg.get('prefix'):
        parts.append(f'<w:t xml:space="preserve">{escape(pn_cfg["prefix"])}</w:t>')
    parts.extend([
        '<w:fldChar w:fldCharType="begin"/>',
        '<w:instrText xml:space="preserve"> PAGE </w:instrText>',
        '<w:fldChar w:fldCharType="separate"/>',
        '<w:t>1</w:t>',
        '<w:fldChar w:fldCharType="end"/>',
    ])
    if pn_cfg.get('suffix'):
        parts.append(f'<w:t xml:space="preserve">{escape(pn_cfg["suffix"])}</w:t>')
    for inner in parts:
        footer._p.append(parse_xml(f'<w:r {NS_DECL}>{pn_rpr}{inner}</w:r>'))
    if restart_at_one:
        insert_sectpr_child_in_order(section._sectPr, parse_xml(f'<w:pgNumType {NS_DECL} w:start="1"/>'))


def setup_document(document: Document, cfg: dict, title: str, defer_page_number: bool = False) -> int:
    section = document.sections[0]
    content_w = apply_section_layout(section, cfg)

    # 若前置目录独立分节且不计页数，则第 1 节不挂载页脚页码；否则直接在本节挂载页码
    if not defer_page_number:
        attach_page_number_footer(section, cfg, restart_at_one=True)

    settings = document.settings.element
    for compat in settings.iter(qn('w:compatSetting')):
        if compat.get(qn('w:name')) == 'compatibilityMode':
            compat.set(qn('w:val'), '15')
    if settings.find(qn('w:compat')) is not None:
        settings.find(qn('w:compat')).addprevious(parse_xml(f'<w:updateFields {NS_DECL} w:val="true"/>'))
    if settings.find(qn('w:themeFontLang')) is not None:
        settings.find(qn('w:themeFontLang')).set(qn('w:eastAsia'), 'zh-CN')

    for rels, reltype in ((document.part.package.rels, RT.THUMBNAIL), (document.part.rels, RT_STYLES_WITH_EFFECTS)):
        for r_id in [k for k, rel in rels.items() if rel.reltype == reltype]:
            del rels[r_id]

    props = document.core_properties
    now = datetime.now(timezone.utc).replace(microsecond=0, tzinfo=None)
    props.title = title
    props.author = ''
    props.comments = ''
    props.last_modified_by = ''
    props.subject = ''
    props.keywords = ''
    props.category = ''
    props.revision = 1
    props.created = now
    props.modified = now
    return content_w


def read_png_size(png_path: Path) -> tuple[int, int]:
    header = png_path.read_bytes()[:24]
    if len(header) < 24 or header[:8] != b'\x89PNG\r\n\x1a\n':
        raise ValueError(f'不是合法 PNG 文件：{png_path}')
    return struct.unpack('>II', header[16:24])


def read_visio_page(vsdx_path: Path) -> tuple[float, float]:
    with zipfile.ZipFile(vsdx_path) as pkg:
        pages = pkg.read('visio/pages/pages.xml')
    root = parse_xml(pages)
    cells = {c.get('N'): float(c.get('V')) for c in root.iter(VISIO_NS + 'Cell') if c.get('N') in ('PageWidth', 'PageHeight')}
    return cells['PageWidth'], cells['PageHeight']


def split_table_row(line: str, line_no: int) -> list[str]:
    if not (line.startswith('|') and line.endswith('|')):
        raise ValueError(f'第 {line_no} 行：表格行须以 | 开头与结尾')
    return [cell.strip() for cell in line[1:-1].split('|')]


def parse_markdown(text: str) -> tuple[str, bool, list[dict]]:
    """解析投标技术方案 Markdown 为结构化块序列。

    自动识别两种顶层形态：
    - 带文档总标题：第 1 行为 `# 方案总标题`（不以数字编号开头），其后正文章节从 `## 1 ...` 开始；
    - 无总标题：直接以 `# 1 概述` 开篇，此时 `#` 即为 Word Heading1。
    """
    lines = text.replace('\r\n', '\n').split('\n')
    if lines and lines[-1] == '':
        lines.pop()

    # 判断是否存在独立的无编号文档总标题
    first_non_empty = next((ln for ln in lines if ln.strip()), '')
    m_first = HEADING_RE.match(first_non_empty)
    has_doc_title = bool(
        m_first
        and len(m_first.group(1)) == 1
        and m_first.group(2).strip() not in ('目录', '修订记录', '技术响应偏离表')
        and not re.match(r'^\d+\s+', m_first.group(2))
    )
    doc_title = m_first.group(2) if has_doc_title else '投标技术方案'

    blocks: list[dict] = []
    i = 0
    seen_doc_title = False
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()
        line_no = i + 1
        if not stripped:
            i += 1
            continue

        # 块级 LaTeX 公式 $$...$$ 或 \[...\]
        if stripped.startswith('$$'):
            if stripped.endswith('$$') and len(stripped) > 4:
                blocks.append({'kind': 'math_block', 'latex': stripped[2:-2].strip(), 'line': line_no})
                i += 1
                continue
            math_lines = [stripped[2:]] if len(stripped) > 2 else []
            i += 1
            while i < len(lines) and not lines[i].strip().endswith('$$'):
                math_lines.append(lines[i])
                i += 1
            if i < len(lines):
                tail = lines[i].strip()[:-2]
                if tail:
                    math_lines.append(tail)
                i += 1
            blocks.append({'kind': 'math_block', 'latex': '\n'.join(math_lines).strip(), 'line': line_no})
            continue

        if stripped.startswith(r'\['):
            if stripped.endswith(r'\]') and len(stripped) > 4:
                blocks.append({'kind': 'math_block', 'latex': stripped[2:-2].strip(), 'line': line_no})
                i += 1
                continue
            math_lines = [stripped[2:]] if len(stripped) > 2 else []
            i += 1
            while i < len(lines) and not lines[i].strip().endswith(r'\]'):
                math_lines.append(lines[i])
                i += 1
            if i < len(lines):
                tail = lines[i].strip()[:-2]
                if tail:
                    math_lines.append(tail)
                i += 1
            blocks.append({'kind': 'math_block', 'latex': '\n'.join(math_lines).strip(), 'line': line_no})
            continue

        # 标题
        hm = HEADING_RE.match(line)
        if hm:
            hashes = len(hm.group(1))
            htext = hm.group(2).strip()
            if has_doc_title and hashes == 1 and not seen_doc_title:
                seen_doc_title = True
                blocks.append({'kind': 'doc_title', 'text': htext, 'line': line_no})
                i += 1
                continue
            if htext in ('修订记录', '目录'):
                blocks.append({'kind': 'front_heading', 'text': htext, 'line': line_no})
                i += 1
                if htext == '目录':
                    toc_entries = []
                    while i < len(lines):
                        if not lines[i].strip():
                            i += 1
                            continue
                        tm = re.match(r'^( *)- (.+)$', lines[i])
                        if not tm:
                            break
                        depth = min(3, len(tm.group(1)) // 2 + 1)
                        toc_entries.append((depth, tm.group(2).strip()))
                        i += 1
                    blocks.append({'kind': 'toc', 'entries': toc_entries, 'line': line_no})
                continue
            level = (hashes - 1) if has_doc_title else hashes
            level = max(1, min(6, level))
            blocks.append({'kind': 'heading', 'level': level, 'text': htext, 'line': line_no})
            i += 1
            continue

        # Markdown 表格
        if stripped.startswith('|'):
            rows = []
            start_no = line_no
            while i < len(lines) and lines[i].strip().startswith('|'):
                rows.append(split_table_row(lines[i].strip(), i + 1))
                i += 1
            if len(rows) >= 2 and all(TABLE_SEP_RE.match(c) for c in rows[1]):
                rows.pop(1)
            # 若上一个块是符合“表 X-Y 名称”的段落，升格为表题
            if blocks and blocks[-1]['kind'] == 'paragraph' and TABLE_CAPTION_RE.match(blocks[-1]['text']):
                blocks[-1]['kind'] = 'table_caption'
            blocks.append({'kind': 'table', 'rows': rows, 'line': start_no})
            continue

        # 图片 + 紧贴下一行图注
        im = IMAGE_RE.match(stripped)
        if im:
            alt, rel_path = im.group(1).strip(), im.group(2).strip()
            caption = alt
            if i + 1 < len(lines) and lines[i + 1].strip():
                next_s = lines[i + 1].strip()
                if next_s == alt or re.match(r'^图\s*(?:\d+-\d+|\d+)\s+\S', next_s):
                    caption = next_s
                    i += 1
            blocks.append({'kind': 'figure', 'path': rel_path, 'caption': caption, 'line': line_no})
            i += 1
            continue

        # 公文三级有序列表与兼容无序列表（含扁平性能节整行加粗序号段 **1. XXX**）
        m_bold_l1 = BOLD_ORDERED_L1_RE.match(stripped)
        m_l1 = ORDERED_L1_RE.match(line)
        m_l2 = ORDERED_L2_RE.match(line)
        m_l3 = ORDERED_L3_RE.match(line)
        m_ul = BULLET_RE.match(line)
        if m_bold_l1:
            blocks.append({
                'kind': 'ordered_l1',
                'text': f'**{m_bold_l1.group(1)}. {m_bold_l1.group(2).strip()}**',
                'keep_next': True,
                'line': line_no,
            })
        elif m_l1:
            body_txt = m_l1.group(2).strip()
            is_standalone_bold = bool(re.fullmatch(r'\*\*[^*]+\*\*', body_txt))
            if is_standalone_bold:
                blocks.append({
                    'kind': 'ordered_l1',
                    'text': f'**{m_l1.group(1)}. {body_txt[2:-2]}**',
                    'keep_next': True,
                    'line': line_no,
                })
            else:
                blocks.append({'kind': 'ordered_l1', 'text': f'{m_l1.group(1)}. {m_l1.group(2)}', 'line': line_no})
        elif m_l2:
            blocks.append({'kind': 'ordered_l2', 'text': f'（{m_l2.group(2)}）{m_l2.group(3)}', 'line': line_no})
        elif m_l3:
            blocks.append({'kind': 'ordered_l3', 'text': f'{m_l3.group(2)}. {m_l3.group(3)}', 'line': line_no})
        elif m_ul:
            blocks.append({'kind': 'bullet', 'text': m_ul.group(2), 'line': line_no})
        else:
            blocks.append({'kind': 'paragraph', 'text': stripped, 'line': line_no})
        i += 1

    return doc_title, has_doc_title, blocks


def detect_deviation_page_col(rows: list[list[str]], current_heading: str) -> int | None:
    """识别技术评分标准索引表、技术响应偏离表等动态页码表的“页码”列下标；非此类表返回 None。"""
    if len(rows) < 2:
        return None
    header = [c.strip() for c in rows[0]]
    page_col = next((i for i, h in enumerate(header) if h in ('页码', '响应页码', '对应页码', '页码范围')), None)
    if page_col is None:
        return None
    is_ref_table = (
        any(k in current_heading for k in ('偏离', '评分', '索引'))
        or any(any(k in h for k in ('偏离', '响应', '技术要求', '评分项目', '评分标准')) for h in header)
    )
    return page_col if is_ref_table else None


def extract_section_refs(cell_text: str) -> list[str] | None:
    """从偏离表页码单元格提取纯节号引用列表；含非节号说明或无节号（如“—”）返回 None。"""
    secs = SECTION_REF_RE.findall(cell_text)
    if not secs:
        return None
    leftover = SECTION_REF_RE.sub('', cell_text)
    leftover = re.sub(r'[、，,;；\s详见:：]+', '', leftover)
    if leftover:
        return None
    return secs


def _visual_width_twips(text: str) -> int:
    """按五号字（10.5pt）估算单行文字视觉宽度（twips）。"""
    w = 0
    for ch in text:
        if ord(ch) < 128:
            w += 105 if ch.isalnum() else 60
        else:
            w += 210
    return w


def compute_col_widths(rows: list[list[str]], content_w: int, page_ref_col: int | None = None) -> list[int]:
    count = len(rows[0])
    if page_ref_col is not None and count >= 4:
        # 偏离表专用列宽：短列保表头不折行，页码列按单行最长“XXX节，p999 - p999”保单行，其余长列按平均丰度加权
        widths = [0] * count
        long_cols: list[int] = []
        weights: dict[int, float] = {}
        for c in range(count):
            col_vals = [row[c] if c < len(row) else '' for row in rows]
            if c == page_ref_col:
                all_secs = [s for v in col_vals[1:] for s in (extract_section_refs(v) or [])]
                longest = max(all_secs, key=len) if all_secs else '4.10.3.1'
                sample = f'{longest}节，p999 - p999'
                need = max(_visual_width_twips(col_vals[0]), _visual_width_twips(sample)) + 220
                widths[c] = min(round(content_w * 0.28), max(1500, need))
                continue
            max_len = max((len(v) for v in col_vals), default=0)
            if max_len <= 5:
                max_vis = max((_visual_width_twips(v) for v in col_vals), default=420)
                widths[c] = max(600, max_vis + 220)
            else:
                long_cols.append(c)
                body_lens = [len(v) for v in col_vals[1:]] or [max_len]
                avg_len = sum(body_lens) / len(body_lens)
                weights[c] = max(14.0, min(85.0, avg_len * 1.35))
        if long_cols:
            min_long_w = 1000
            while long_cols:
                rest = content_w - sum(widths[c] for c in range(count) if c not in long_cols)
                total_wt = sum(weights[c] for c in long_cols) or 1.0
                narrow = [c for c in long_cols if rest * weights[c] / total_wt < min_long_w]
                if not narrow:
                    break
                for c in narrow:
                    widths[c] = min_long_w
                    long_cols.remove(c)
            if long_cols:
                rest = content_w - sum(widths[c] for c in range(count) if c not in long_cols)
                total_wt = sum(weights[c] for c in long_cols) or 1.0
                for c in long_cols:
                    widths[c] = round(rest * weights[c] / total_wt)
        total = sum(widths)
        if total > content_w:
            widths = [round(w * content_w / total) for w in widths]
        widths[-1] += content_w - sum(widths)
        return [max(450, w) for w in widths]

    lengths = [max(2, *(len(row[c]) if c < len(row) else 0 for row in rows)) for c in range(count)]
    short_w = lambda n: n * 210 + 360
    widths = [short_w(l) if l <= 8 else 0 for l in lengths]
    long_cols = [c for c in range(count) if lengths[c] > 8]
    if long_cols:
        while long_cols:
            rest = content_w - sum(widths[c] for c in range(count) if c not in long_cols)
            total_l = sum(min(lengths[c], 60) for c in long_cols) or 1
            narrow = [c for c in long_cols if rest * min(lengths[c], 60) / total_l < short_w(8)]
            if not narrow:
                break
            for c in narrow:
                widths[c] = short_w(8)
                long_cols.remove(c)
        if long_cols:
            rest = content_w - sum(widths[c] for c in range(count) if c not in long_cols)
            total_l = sum(min(lengths[c], 60) for c in long_cols) or 1
            for c in long_cols:
                widths[c] = round(rest * min(lengths[c], 60) / total_l)
    elif sum(widths) < content_w:
        rest = content_w - sum(widths)
        widths = [w + rest // count for w in widths]
    total = sum(widths)
    if total > content_w:
        widths = [round(w * content_w / total) for w in widths]
    widths[-1] += content_w - sum(widths)
    return [max(450, w) for w in widths]


def resolve_vsdx(img_path: Path, md_dir: Path, explicit_vsdx_dir: Path | None) -> Path | None:
    stem = img_path.stem
    candidates: list[Path] = []
    if explicit_vsdx_dir is not None:
        candidates.append(explicit_vsdx_dir / f'{stem}.vsdx')
    candidates.extend([
        md_dir / 'vsdx' / f'{stem}.vsdx',
        img_path.parent.parent / 'vsdx' / f'{stem}.vsdx',
        img_path.with_suffix('.vsdx'),
    ])
    for cand in candidates:
        if cand.is_file():
            return cand
    return None


class BidDocxBuilder:
    def __init__(self, document: Document, cfg: dict, md_dir: Path, content_w: int, vsdx_dir: Path | None, embed_mode: str, ui_prefix: str):
        self.document = document
        self.cfg = cfg
        self.md_dir = md_dir
        self.content_w = content_w
        self.vsdx_dir = vsdx_dir
        self.embed_mode = embed_mode
        self.ui_prefix = ui_prefix
        self.body = document.element.body
        self.ole_count = 0
        self.png_count = 0
        self.math_omml = 0
        self.math_fallback = 0
        self.section_bookmarks: dict[str, dict] = {}
        self.page_ref_items = 0
        self.page_ref_fields = 0
        self.previous_kind = ''

    def write_rich_runs(self, paragraph, text: str) -> None:
        """写入段落文本，支持行内 LaTeX → OMML 与局部 **加粗**。"""
        pos = 0
        for m in INLINE_TOKEN_RE.finditer(text):
            if m.start() > pos:
                paragraph.add_run(text[pos:m.start()])
            tok = m.group(1)
            if tok.startswith('**') and tok.endswith('**'):
                r = paragraph.add_run(tok[2:-2])
                r.bold = True
            else:
                latex = tok[2:-2] if tok.startswith(r'\(') else tok[1:-1]
                omml = try_latex_to_omml(latex, display=False) if try_latex_to_omml else None
                if omml is not None:
                    paragraph._p.append(omml)
                    self.math_omml += 1
                else:
                    paragraph.add_run(tok)
                    self.math_fallback += 1
            pos = m.end()
        if pos < len(text):
            paragraph.add_run(text[pos:])

    def add_styled_paragraph(self, text: str, style_name: str):
        p = self.document.add_paragraph(style=style_name)
        if text:
            self.write_rich_runs(p, text)
        return p

    def _plan_bookmarks_and_pages(
        self,
        blocks: list[dict],
        max_lvl: int,
        need_toc: bool,
    ) -> tuple[list[dict], dict[int, list[tuple[str, int]]]]:
        """规划目录书签、全部 1..6 级编号节的起止书签（_SecS_/_SecE_）并估算每块所在起止页码。"""
        pg = self.cfg['page']
        page_h_pt = (pg['height_cm'] - pg['margin_top_cm'] - pg['margin_bottom_cm']) * 72.0 / 2.54
        ls = self.cfg['line_spacing']
        body_sz = float(self.cfg['body']['size_pt'])
        line_h_pt = float(ls.get('value_pt', 22.0)) if ls.get('rule', 'auto') == 'exact' else body_sz * float(ls.get('multiple', 1.5))
        cpl = max(20, int((self.content_w / 20.0) / max(body_sz, 1.0)))
        h1_breaks = bool(self.cfg['headings'].get('1', {}).get('page_break_before', False))
        max_w_in = max(1.0, (self.content_w - 200) / 1440.0)
        max_h_in = float(self.cfg['figure_table'].get('max_height_cm', 21.0)) / 2.54

        in_body = not any(b['kind'] == 'toc' for b in blocks)
        seen_first_h1 = False
        est_page = 1
        y_pt = 0.0
        toc_seq = 0
        next_bm_id = 100
        targets: list[dict] = []
        block_pages: dict[int, tuple[int, int]] = {}
        section_headings: list[tuple[int, int, str]] = []  # (block_idx, level, sec_num)
        current_heading = ''

        def consume(h_pt: float) -> tuple[int, int]:
            nonlocal est_page, y_pt
            if y_pt > 0 and y_pt + h_pt > page_h_pt:
                est_page += 1
                y_pt = 0.0
            start_p = est_page
            y_pt += h_pt
            while y_pt > page_h_pt:
                est_page += 1
                y_pt -= page_h_pt
            return start_p, est_page

        for b_idx, block in enumerate(blocks):
            kind = block['kind']
            if kind == 'toc':
                in_body = True
                est_page = 1
                y_pt = 0.0
                continue
            if kind == 'front_heading':
                current_heading = block['text']
                continue
            if not in_body:
                continue

            if kind == 'heading':
                lvl = block['level']
                current_heading = block['text']
                if lvl == 1:
                    if seen_first_h1 and h1_breaks:
                        est_page += 1
                        y_pt = 0.0
                    seen_first_h1 = True
                h_cfg = self.cfg['headings'].get(str(lvl), self.cfg['headings']['3'])
                h_pt = line_h_pt + float(h_cfg.get('space_before_pt', 0)) + float(h_cfg.get('space_after_pt', 0))
                if y_pt > 0 and y_pt + h_pt + line_h_pt > page_h_pt:
                    est_page += 1
                    y_pt = 0.0
                start_p = est_page
                if need_toc and 1 <= lvl <= max_lvl:
                    toc_seq += 1
                    next_bm_id += 1
                    bm_name = f'_Toc{100000 + toc_seq}'
                    block['bookmark'] = bm_name
                    block['bookmark_id'] = next_bm_id
                    block['est_page'] = est_page
                    targets.append({'level': lvl, 'text': block['text'], 'bookmark': bm_name, 'est_page': est_page})
                nm = SECTION_NUM_HEADING_RE.match(block['text'].strip())
                if nm:
                    section_headings.append((b_idx, lvl, nm.group(1)))
                y_pt += h_pt
                block_pages[b_idx] = (start_p, est_page)
            elif kind in ('paragraph', 'ordered_l1', 'ordered_l2', 'ordered_l3', 'bullet'):
                txt = block.get('text', '')
                lines_n = max(1, (len(txt) + 2 + cpl - 1) // cpl)
                block_pages[b_idx] = consume(lines_n * line_h_pt)
            elif kind == 'table_caption':
                block_pages[b_idx] = consume(line_h_pt + 6.0)
            elif kind == 'table':
                rows = block.get('rows', [])
                if not rows:
                    block_pages[b_idx] = (est_page, est_page)
                else:
                    page_col = detect_deviation_page_col(rows, current_heading)
                    widths = compute_col_widths(rows, self.content_w, page_ref_col=page_col)
                    tbl_start = None
                    header_h = 22.0
                    for r_idx, row in enumerate(rows):
                        max_lines = 1
                        for c_idx, w in enumerate(widths):
                            val = row[c_idx] if c_idx < len(row) else ''
                            if page_col is not None and r_idx >= 1 and c_idx == page_col:
                                secs = extract_section_refs(val)
                                if secs:
                                    max_lines = max(max_lines, 1 + len(secs))
                                    continue
                            usable = max(220, w - 180)
                            sub_parts = CELL_BR_RE.split(val)
                            c_lines = sum(max(1, (_visual_width_twips(sp) + usable - 1) // usable) for sp in sub_parts)
                            max_lines = max(max_lines, c_lines)
                        rh = max_lines * 13.0 + 7.0
                        if r_idx == 0:
                            header_h = rh
                        prev_pg = est_page
                        r_start, r_end = consume(rh)
                        if tbl_start is None:
                            tbl_start = r_start
                        elif r_end > prev_pg and r_idx > 0:
                            # 跨页时重复表头额外消耗高度
                            y_pt = min(page_h_pt, y_pt + header_h)
                    block_pages[b_idx] = (tbl_start or est_page, est_page)
            elif kind == 'figure':
                img_path = (self.md_dir / block['path']).resolve()
                fig_h_pt = 220.0
                if img_path.is_file():
                    try:
                        px_w, px_h = read_png_size(img_path)
                        nat_w, nat_h = px_w / 192.0, px_h / 192.0
                        sc = min(1.0, max_w_in / nat_w, max_h_in / nat_h)
                        fig_h_pt = nat_h * sc * 72.0 + line_h_pt + 14.0
                    except Exception:
                        pass
                block_pages[b_idx] = consume(fig_h_pt)
            elif kind == 'math_block':
                block_pages[b_idx] = consume(44.0)

        # 为每个编号节分配独立隐藏起止书签（独立于 _Toc* 书签，确保 Word 更新目录不破坏偏离表引用）
        self.section_bookmarks = {}
        end_bookmarks_by_block: dict[int, list[tuple[str, int]]] = {}
        for h_idx, h_lvl, sec_num in section_headings:
            if sec_num in self.section_bookmarks:
                continue
            stop_idx = len(blocks)
            for j in range(h_idx + 1, len(blocks)):
                jk = blocks[j]['kind']
                if jk in ('front_heading', 'toc') or (jk == 'heading' and blocks[j]['level'] <= h_lvl):
                    stop_idx = j
                    break
            end_idx = stop_idx - 1
            while end_idx > h_idx and end_idx not in block_pages:
                end_idx -= 1
            safe_key = sec_num.replace('.', '_')
            start_bm = f'_SecS_{safe_key}'
            end_bm = f'_SecE_{safe_key}'
            next_bm_id += 1
            start_id = next_bm_id
            next_bm_id += 1
            end_id = next_bm_id
            blocks[h_idx]['sec_start_bm'] = (start_bm, start_id)
            end_bookmarks_by_block.setdefault(end_idx, []).append((end_bm, end_id))
            est_start = block_pages.get(h_idx, (1, 1))[0]
            est_end = max(est_start, block_pages.get(end_idx, (est_start, est_start))[1])
            self.section_bookmarks[sec_num] = {
                'start_bm': start_bm,
                'end_bm': end_bm,
                'est_start': est_start,
                'est_end': est_end,
            }

        return targets, end_bookmarks_by_block

    @staticmethod
    def _insert_zero_width_bookmark(p_el, bm_name: str, bm_id: int, at_start: bool = False) -> None:
        """在段落首部（<w:pPr> 后）或尾部插入零宽位置书签，供 PAGEREF 精准定位起止页码。"""
        bm_s = parse_xml(f'<w:bookmarkStart {NS_DECL} w:id="{bm_id}" w:name="{bm_name}"/>')
        bm_e = parse_xml(f'<w:bookmarkEnd {NS_DECL} w:id="{bm_id}"/>')
        if at_start:
            p_pr = p_el.find(qn('w:pPr'))
            if p_pr is not None:
                p_pr.addnext(bm_e)
                p_pr.addnext(bm_s)
            else:
                p_el.insert(0, bm_e)
                p_el.insert(0, bm_s)
        else:
            p_el.append(bm_s)
            p_el.append(bm_e)

    def add_toc(self, targets: list[dict]) -> None:
        toc_cfg = self.cfg.get('toc', {})
        levels_str = toc_cfg.get('levels', '1-3')
        latin = self.cfg['fonts']['latin']
        toc_ea = toc_cfg.get('east_asia', self.cfg['body']['east_asia'])
        toc_sz = float(toc_cfg.get('size_pt', self.cfg['body']['size_pt']))
        toc_bold = bool(toc_cfg.get('bold', False))
        run_rpr = rpr_xml(toc_ea, latin, toc_sz, toc_bold, no_underline=True)

        if not targets:
            p = self.document.add_paragraph(style='toc 1')
            for inner in (
                '<w:fldChar w:fldCharType="begin" w:dirty="true"/>',
                f'<w:instrText xml:space="preserve"> TOC \\o "{levels_str}" \\h \\z \\u </w:instrText>',
                '<w:fldChar w:fldCharType="separate"/>',
                '<w:t>（打开文档后右键更新域以生成目录）</w:t>',
                '<w:fldChar w:fldCharType="end"/>',
            ):
                p._p.append(parse_xml(f'<w:r {NS_DECL}>{run_rpr}{inner}</w:r>'))
            return

        for idx, item in enumerate(targets):
            lvl = min(3, max(1, item['level']))
            bm = item['bookmark']
            txt = item['text'].strip()
            est_pg = str(item['est_page'])
            p = self.document.add_paragraph(style=f'toc {lvl}')
            if idx == 0:
                for inner in (
                    '<w:fldChar w:fldCharType="begin" w:dirty="true"/>',
                    f'<w:instrText xml:space="preserve"> TOC \\o "{levels_str}" \\h \\z \\u </w:instrText>',
                    '<w:fldChar w:fldCharType="separate"/>',
                ):
                    p._p.append(parse_xml(f'<w:r {NS_DECL}>{inner}</w:r>'))
            # 每个目录条目均为靠左无缩进标题 + 右对齐点状前导符制表位 + PAGEREF 书签动态页码
            hyperlink_xml = (
                f'<w:hyperlink {NS_DECL} w:anchor="{bm}" w:history="1">'
                f'<w:r>{run_rpr}<w:t xml:space="preserve">{escape(txt)}</w:t></w:r>'
                f'<w:r>{run_rpr}<w:tab/></w:r>'
                f'<w:r>{run_rpr}<w:fldChar w:fldCharType="begin"/></w:r>'
                f'<w:r>{run_rpr}<w:instrText xml:space="preserve"> PAGEREF {bm} \\h </w:instrText></w:r>'
                f'<w:r>{run_rpr}<w:fldChar w:fldCharType="separate"/></w:r>'
                f'<w:r>{run_rpr}<w:t>{est_pg}</w:t></w:r>'
                f'<w:r>{run_rpr}<w:fldChar w:fldCharType="end"/></w:r>'
                f'</w:hyperlink>'
            )
            p._p.append(parse_xml(hyperlink_xml))
            if idx == len(targets) - 1:
                p._p.append(parse_xml(f'<w:r {NS_DECL}><w:fldChar w:fldCharType="end"/></w:r>'))

    def start_body_section(self) -> None:
        """在目录结束且 TOC 域闭合后插入下一页分节符，使目录无页码、正文从第 1 页重新编页。"""
        body_sec = self.document.add_section(WD_SECTION.NEW_PAGE)
        # 压缩分节符所在空段落高度，避免占行导致目录末页多出一张空白页
        sec_p = self.document.paragraphs[-1]._p
        p_pr = sec_p.find(qn('w:pPr'))
        sect_pr_prev = p_pr.find(qn('w:sectPr')) if p_pr is not None else None
        if sect_pr_prev is not None:
            sect_pr_prev.addprevious(parse_xml(f'<w:spacing {NS_DECL} w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>'))
            sect_pr_prev.addprevious(parse_xml(f'<w:rPr {NS_DECL}><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr>'))
        apply_section_layout(body_sec, self.cfg)
        insert_sectpr_child_in_order(body_sec._sectPr, parse_xml(f'<w:type {NS_DECL} w:val="nextPage"/>'))
        attach_page_number_footer(body_sec, self.cfg, restart_at_one=True)

    def add_math_block(self, latex: str):
        p = self.document.add_paragraph(style='公式段落')
        omml = try_latex_to_omml(latex, display=True) if try_latex_to_omml else None
        if omml is not None:
            p._p.append(omml)
            self.math_omml += 1
        else:
            p.add_run(f'$${latex}$$')
            self.math_fallback += 1
        return p._p

    @staticmethod
    def _append_pageref_field_xml(p_el, bm_name: str, cached_page: int) -> None:
        """向段落追加单个原生 Word PAGEREF 域（带 dirty 标记与估算缓存页码，支持 Ctrl+点击跳转）。"""
        for inner in (
            '<w:fldChar w:fldCharType="begin" w:dirty="true"/>',
            f'<w:instrText xml:space="preserve"> PAGEREF {bm_name} \\h </w:instrText>',
            '<w:fldChar w:fldCharType="separate"/>',
            f'<w:t>{cached_page}</w:t>',
            '<w:fldChar w:fldCharType="end"/>',
        ):
            p_el.append(parse_xml(f'<w:r {NS_DECL}>{inner}</w:r>'))

    def _fill_deviation_page_cell(self, tc_el, p_style: str, sec_nums: list[str], line_no: int) -> None:
        """将偏离表页码单元格填充为：首行“详见：”，下方逐行“XXX节，p{起页域} - p{止页域}”。"""
        first_p = tc_el.find(qn('w:p'))
        first_p.append(parse_xml(f'<w:r {NS_DECL}><w:t xml:space="preserve">详见：</w:t></w:r>'))
        missing = [s for s in sec_nums if s not in self.section_bookmarks]
        if missing:
            raise ValueError(f'第 {line_no} 行附近偏离表页码列引用了正文不存在的节号：{"、".join(missing)}')
        for sec_num in sec_nums:
            info = self.section_bookmarks[sec_num]
            p_el = parse_xml(f'<w:p {NS_DECL}><w:pPr><w:pStyle w:val="{p_style}"/></w:pPr></w:p>')
            p_el.append(parse_xml(f'<w:r {NS_DECL}><w:t xml:space="preserve">{escape(sec_num)}节，p</w:t></w:r>'))
            self._append_pageref_field_xml(p_el, info['start_bm'], info['est_start'])
            p_el.append(parse_xml(f'<w:r {NS_DECL}><w:t xml:space="preserve"> - p</w:t></w:r>'))
            self._append_pageref_field_xml(p_el, info['end_bm'], info['est_end'])
            tc_el.append(p_el)
            self.page_ref_items += 1
            self.page_ref_fields += 2

    def add_data_table(self, rows: list[list[str]], current_heading: str = '', line_no: int = 0):
        t_cfg = self.cfg['table']
        page_ref_col = detect_deviation_page_col(rows, current_heading) if self.section_bookmarks else None
        widths = compute_col_widths(rows, self.content_w, page_ref_col=page_ref_col)
        col_count = len(widths)
        border_sz = round(float(t_cfg.get('border_size_pt', 0.5)) * 8)
        border_col = t_cfg.get('border_color', '000000')
        if t_cfg.get('show_all_borders', True):
            b_attr = f'w:val="single" w:sz="{border_sz}" w:space="0" w:color="{border_col}"'
        else:
            b_attr = 'w:val="none" w:sz="0" w:space="0" w:color="auto"'
        borders_xml = ''.join(f'<w:{side} {b_attr}/>' for side in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'))
        header_fill = t_cfg.get('header_fill', '')
        grid = ''.join(f'<w:gridCol w:w="{w}"/>' for w in widths)

        tbl_el = parse_xml(
            f'<w:tbl {NS_DECL}><w:tblPr><w:tblW w:w="{self.content_w}" w:type="dxa"/>'
            f'<w:tblInd w:w="0" w:type="dxa"/><w:tblBorders>{borders_xml}</w:tblBorders>'
            '<w:tblLayout w:type="fixed"/>'
            '<w:tblCellMar><w:top w:w="50" w:type="dxa"/><w:left w:w="90" w:type="dxa"/>'
            '<w:bottom w:w="50" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar>'
            '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>'
            f'</w:tblPr><w:tblGrid>{grid}</w:tblGrid></w:tbl>'
        )
        last_p = None
        for r_idx, row in enumerate(rows):
            is_header = r_idx == 0
            tr_pr = '<w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>' if is_header else '<w:trPr><w:cantSplit/></w:trPr>'
            shd = f'<w:shd w:val="clear" w:color="auto" w:fill="{header_fill}"/>' if (is_header and header_fill) else ''
            p_style = 'TableHeading' if is_header else 'TableText'
            padded = list(row) + [''] * max(0, col_count - len(row))
            tr_el = parse_xml(f'<w:tr {NS_DECL}>{tr_pr}</w:tr>')
            for c_idx, (w, cell_text) in enumerate(zip(widths, padded[:col_count])):
                tc_el = parse_xml(
                    f'<w:tc {NS_DECL}><w:tcPr><w:tcW w:w="{w}" w:type="dxa"/>{shd}<w:vAlign w:val="center"/></w:tcPr>'
                    f'<w:p><w:pPr><w:pStyle w:val="{p_style}"/></w:pPr></w:p></w:tc>'
                )
                secs = extract_section_refs(cell_text) if (not is_header and page_ref_col is not None and c_idx == page_ref_col) else None
                if secs:
                    self._fill_deviation_page_cell(tc_el, p_style, secs, line_no + r_idx)
                else:
                    sub_parts = CELL_BR_RE.split(cell_text)
                    p_el = tc_el.find(qn('w:p'))
                    self._append_rich_runs_xml(p_el, sub_parts[0])
                    for extra_part in sub_parts[1:]:
                        extra_p = parse_xml(f'<w:p {NS_DECL}><w:pPr><w:pStyle w:val="{p_style}"/></w:pPr></w:p>')
                        self._append_rich_runs_xml(extra_p, extra_part)
                        tc_el.append(extra_p)
                ps = tc_el.findall(qn('w:p'))
                if ps:
                    last_p = ps[-1]
                tr_el.append(tc_el)
            tbl_el.append(tr_el)
        self.body.sectPr.addprevious(tbl_el)
        return last_p

    def _append_rich_runs_xml(self, p_el, text: str) -> None:
        """向底层 w:p 节点写入富文本（支持表格单元格中的行内 LaTeX → OMML 与 **加粗**）。"""
        pos = 0
        for m in INLINE_TOKEN_RE.finditer(text):
            if m.start() > pos:
                chunk = text[pos:m.start()]
                p_el.append(parse_xml(f'<w:r {NS_DECL}><w:t xml:space="preserve">{escape(chunk)}</w:t></w:r>'))
            tok = m.group(1)
            if tok.startswith('**') and tok.endswith('**'):
                inner = tok[2:-2]
                p_el.append(parse_xml(f'<w:r {NS_DECL}><w:rPr><w:b/><w:bCs/></w:rPr><w:t xml:space="preserve">{escape(inner)}</w:t></w:r>'))
            else:
                latex = tok[2:-2] if tok.startswith(r'\(') else tok[1:-1]
                omml = try_latex_to_omml(latex, display=False) if try_latex_to_omml else None
                if omml is not None:
                    p_el.append(omml)
                    self.math_omml += 1
                else:
                    p_el.append(parse_xml(f'<w:r {NS_DECL}><w:t xml:space="preserve">{escape(tok)}</w:t></w:r>'))
                    self.math_fallback += 1
            pos = m.end()
        if pos < len(text):
            tail = text[pos:]
            p_el.append(parse_xml(f'<w:r {NS_DECL}><w:t xml:space="preserve">{escape(tail)}</w:t></w:r>'))

    def _build_visio_ole_xml(self, png_path: Path, vsdx_path: Path, max_w_in: float, max_h_in: float) -> str:
        page_w, page_h = read_visio_page(vsdx_path)
        png_w, png_h = read_png_size(png_path)
        # 若 PNG 预览图与 Visio 页面宽高比偏差 > 3%，以 PNG 实际比例做温和保护提示，不截断
        scale = min(1.0, max_w_in / page_w, max_h_in / page_h)
        if page_w * scale < 0.2 or page_h * scale < 0.2:
            scale = min(max_w_in / page_w, max_h_in / page_h)
        self.ole_count += 1
        n = self.ole_count
        image_rid, _ = self.document.part.get_or_add_image(str(png_path))
        pkg_part = Part(
            PackURI(f'/word/embeddings/Microsoft_Visio_Drawing{n}.vsdx'),
            VISIO_CONTENT_TYPE,
            vsdx_path.read_bytes(),
            self.document.part.package,
        )
        obj_rid = self.document.part.relate_to(pkg_part, RT.PACKAGE)
        shape_id = f'_x0000_i{1024 + n}'
        shapetype = ''
        if n == 1:
            formulas = [
                'if lineDrawn pixelLineWidth 0', 'sum @0 1 0', 'sum 0 0 @1', 'prod @2 1 2',
                'prod @3 21600 pixelWidth', 'prod @3 21600 pixelHeight', 'sum @0 0 1',
                'prod @6 1 2', 'prod @7 21600 pixelWidth', 'sum @8 21600 0',
                'prod @7 21600 pixelHeight', 'sum @10 21600 0',
            ]
            shapetype = (
                '<v:shapetype id="_x0000_t75" coordsize="21600,21600" o:spt="75" o:preferrelative="t" '
                'path="m@4@5l@4@11@9@11@9@5xe" filled="f" stroked="f"><v:stroke joinstyle="miter"/><v:formulas>'
                + ''.join(f'<v:f eqn="{f}"/>' for f in formulas)
                + '</v:formulas><v:path o:extrusionok="f" gradientshapeok="t" o:connecttype="rect"/>'
                '<o:lock v:ext="edit" aspectratio="t"/></v:shapetype>'
            )
        return (
            f'<w:object {NS_DECL} w:dxaOrig="{round(page_w * 1440)}" w:dyaOrig="{round(page_h * 1440)}">{shapetype}'
            f'<v:shape id="{shape_id}" type="#_x0000_t75" style="width:{page_w * 72 * scale:.2f}pt;height:{page_h * 72 * scale:.2f}pt" o:ole="">'
            f'<v:imagedata r:id="{image_rid}" o:title=""/></v:shape>'
            f'<o:OLEObject Type="Embed" ProgID="{VISIO_PROG_ID}" ShapeID="{shape_id}" DrawAspect="Content" '
            f'ObjectID="_{1800000000 + n}" r:id="{obj_rid}"/></w:object>'
        )

    def add_figure(self, block: dict) -> None:
        """按配置将图放入特制的 1 列 2 行表格（第 1 行图片/Visio居中，第 2 行图题目居中），或普通段落。"""
        ft_cfg = self.cfg['figure_table']
        img_path = (self.md_dir / block['path']).resolve()
        if not img_path.is_file():
            raise FileNotFoundError(f'第 {block["line"]} 行：找不到图片 {block["path"]}')

        is_ui = img_path.name.startswith(self.ui_prefix)
        vsdx_path = None if (self.embed_mode == 'png' or is_ui) else resolve_vsdx(img_path, self.md_dir, self.vsdx_dir)
        if self.embed_mode == 'visio' and not is_ui and vsdx_path is None:
            raise FileNotFoundError(f'第 {block["line"]} 行：visio 模式下缺少 {img_path.stem}.vsdx')

        # 留出表格单元格左右内边距（共 0.25 英寸）
        max_w_in = max(1.0, (self.content_w - 200) / 1440.0)
        max_h_in = float(ft_cfg.get('max_height_cm', 21.0)) / 2.54

        if ft_cfg.get('enabled', True):
            # 1 列 2 行特制图框表格
            tbl = self.document.add_table(rows=2, cols=1)
            tbl.autofit = False
            tbl_pr = tbl._tbl.tblPr
            for old_tag in ('w:tblW', 'w:tblBorders', 'w:tblLayout', 'w:tblCellMar'):
                el = tbl_pr.find(qn(old_tag))
                if el is not None:
                    tbl_pr.remove(el)
            tbl_pr.append(parse_xml(f'<w:tblW {NS_DECL} w:w="{self.content_w}" w:type="dxa"/>'))
            tbl_pr.append(parse_xml(f'<w:tblLayout {NS_DECL} w:type="fixed"/>'))
            if ft_cfg.get('show_borders', False):
                b_sz = round(float(ft_cfg.get('border_size_pt', 0.5)) * 8)
                b_col = ft_cfg.get('border_color', '000000')
                b_attr = f'w:val="single" w:sz="{b_sz}" w:space="0" w:color="{b_col}"'
            else:
                b_attr = 'w:val="none" w:sz="0" w:space="0" w:color="auto"'
            tbl_pr.append(parse_xml(
                f'<w:tblBorders {NS_DECL}>'
                + ''.join(f'<w:{s} {b_attr}/>' for s in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'))
                + '</w:tblBorders>'
            ))
            tbl_pr.append(parse_xml(
                f'<w:tblCellMar {NS_DECL}><w:top w:w="40" w:type="dxa"/><w:left w:w="60" w:type="dxa"/>'
                '<w:bottom w:w="40" w:type="dxa"/><w:right w:w="60" w:type="dxa"/></w:tblCellMar>'
            ))
            # 设置列宽与两行防拆页
            tbl._tbl.tblGrid.gridCol_lst[0].w = Twips(self.content_w)
            for row in tbl.rows:
                tr_pr = row._tr.get_or_add_trPr()
                tr_pr.append(parse_xml(f'<w:cantSplit {NS_DECL}/>'))
                tc_pr = row.cells[0]._tc.get_or_add_tcPr()
                old_w = tc_pr.find(qn('w:tcW'))
                if old_w is not None:
                    tc_pr.remove(old_w)
                tc_pr.append(parse_xml(f'<w:tcW {NS_DECL} w:w="{self.content_w}" w:type="dxa"/>'))
                tc_pr.append(parse_xml(f'<w:vAlign {NS_DECL} w:val="center"/>'))

            # 第 1 行：放图居中（FigureImage 样式自带 keepNext，使两行永不拆页！）
            p_img = tbl.cell(0, 0).paragraphs[0]
            p_img.style = '图画框段落'
            # 第 2 行：放图题目居中（FigureCaption 样式：黑体小四号居中）
            p_cap = tbl.cell(1, 0).paragraphs[0]
            p_cap.style = '图题'
            p_cap.add_run(block['caption'])
        else:
            p_img = self.document.add_paragraph(style='图画框段落')
            p_cap = self.document.add_paragraph(style='图题')
            p_cap.add_run(block['caption'])

        if vsdx_path is not None:
            ole_xml = self._build_visio_ole_xml(img_path, vsdx_path, max_w_in, max_h_in)
            p_img.add_run()._r.append(parse_xml(ole_xml))
        else:
            px_w, px_h = read_png_size(img_path)
            # 2x 截图按 192 DPI 折算自然英寸，不超过版心宽与最大图高
            nat_w = px_w / 192.0
            nat_h = px_h / 192.0
            scale = min(1.0, max_w_in / nat_w, max_h_in / nat_h)
            disp_w = nat_w * scale
            disp_h = nat_h * scale
            p_img.add_run().add_picture(str(img_path), width=Inches(disp_w), height=Inches(disp_h))
            self.png_count += 1
        return p_cap._p

    def build_blocks(self, blocks: list[dict]) -> None:
        toc_cfg = self.cfg.get('toc', {})
        levels_str = toc_cfg.get('levels', '1-3')
        max_lvl = int(levels_str.split('-')[-1]) if '-' in levels_str else 3
        exclude_toc_pages = bool(toc_cfg.get('exclude_from_page_count', True))
        toc_page_break = bool(toc_cfg.get('page_break_after', True))
        h1_page_break = bool(self.cfg['headings'].get('1', {}).get('page_break_before', False))

        has_toc = any(b['kind'] == 'toc' for b in blocks)
        toc_targets, end_bookmarks_by_block = self._plan_bookmarks_and_pages(blocks, max_lvl, need_toc=has_toc)
        need_break_on_first_heading = False
        seen_first_h1 = False
        current_heading = ''

        for b_idx, block in enumerate(blocks):
            kind = block['kind']
            last_p = None
            if kind == 'doc_title':
                last_p = self.add_styled_paragraph(block['text'], 'Title')._p
            elif kind == 'front_heading':
                current_heading = block['text']
                p = self.add_styled_paragraph(block['text'], 'TOC Heading')
                if block['text'] == '目录' and self.previous_kind not in ('', 'doc_title'):
                    p.paragraph_format.page_break_before = True
                last_p = p._p
            elif kind == 'toc':
                self.add_toc(toc_targets)
                if exclude_toc_pages:
                    self.start_body_section()
                    self.previous_kind = 'section_break'
                    continue
                if toc_page_break:
                    need_break_on_first_heading = True
            elif kind == 'heading':
                current_heading = block['text']
                p = self.add_styled_paragraph(block['text'], f'Heading {block["level"]}')
                if block.get('bookmark'):
                    bm_start = parse_xml(
                        f'<w:bookmarkStart {NS_DECL} w:id="{block["bookmark_id"]}" w:name="{block["bookmark"]}"/>'
                    )
                    bm_end = parse_xml(f'<w:bookmarkEnd {NS_DECL} w:id="{block["bookmark_id"]}"/>')
                    p_pr = p._p.find(qn('w:pPr'))
                    if p_pr is not None:
                        p_pr.addnext(bm_start)
                    else:
                        p._p.insert(0, bm_start)
                    p._p.append(bm_end)
                if block.get('sec_start_bm'):
                    s_name, s_id = block['sec_start_bm']
                    self._insert_zero_width_bookmark(p._p, s_name, s_id, at_start=True)
                if block['level'] == 1:
                    if not seen_first_h1:
                        seen_first_h1 = True
                        if need_break_on_first_heading:
                            p.paragraph_format.page_break_before = True
                            need_break_on_first_heading = False
                        elif h1_page_break and self.previous_kind in ('', 'doc_title', 'section_break'):
                            # 紧接分节符、文档开篇或无目录总标题之后的首个一级章已在页首，抑制重复分页防空白页
                            p.paragraph_format.page_break_before = False
                elif need_break_on_first_heading:
                    p.paragraph_format.page_break_before = True
                    need_break_on_first_heading = False
                last_p = p._p
            elif kind == 'paragraph':
                last_p = self.add_styled_paragraph(block['text'], 'Body Text')._p
            elif kind == 'ordered_l1':
                p = self.add_styled_paragraph(block['text'], '公文一级条目')
                if block.get('keep_next'):
                    p.paragraph_format.keep_with_next = True
                last_p = p._p
            elif kind == 'ordered_l2':
                last_p = self.add_styled_paragraph(block['text'], '公文二级条目')._p
            elif kind == 'ordered_l3':
                last_p = self.add_styled_paragraph(block['text'], '公文三级条目')._p
            elif kind == 'bullet':
                last_p = self.add_styled_paragraph(f'•  {block["text"]}', '项目符号条目')._p
            elif kind == 'table_caption':
                last_p = self.add_styled_paragraph(block['text'], '表题')._p
            elif kind == 'table':
                last_p = self.add_data_table(block['rows'], current_heading=current_heading, line_no=block['line'])
            elif kind == 'figure':
                last_p = self.add_figure(block)
            elif kind == 'math_block':
                last_p = self.add_math_block(block['latex'])
            if last_p is not None and b_idx in end_bookmarks_by_block:
                for e_name, e_id in end_bookmarks_by_block[b_idx]:
                    self._insert_zero_width_bookmark(last_p, e_name, e_id, at_start=False)
            self.previous_kind = kind


def build(
    md_path: Path,
    out_path: Path,
    cfg: dict,
    vsdx_dir: Path | None,
    embed_mode: str,
    ui_prefix: str,
    include_toc: bool = False,
) -> dict:
    title, _, blocks = parse_markdown(md_path.read_text(encoding='utf-8'))
    if include_toc and not any(b['kind'] == 'toc' for b in blocks):
        insert_pos = 1 if (blocks and blocks[0]['kind'] == 'doc_title') else 0
        blocks[insert_pos:insert_pos] = [
            {'kind': 'front_heading', 'text': '目录', 'line': 0},
            {'kind': 'toc', 'entries': [], 'line': 0},
        ]
    has_toc = any(b['kind'] == 'toc' for b in blocks)
    defer_page_number = bool(has_toc and cfg.get('toc', {}).get('exclude_from_page_count', True))

    document = Document()
    for p in list(document.paragraphs):
        p._p.getparent().remove(p._p)
    content_w = setup_document(document, cfg, title, defer_page_number=defer_page_number)
    setup_styles(document, cfg, content_w)
    builder = BidDocxBuilder(document, cfg, md_path.parent, content_w, vsdx_dir, embed_mode, ui_prefix)
    builder.build_blocks(blocks)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    document.save(out_path)
    return {
        'headings': sum(1 for b in blocks if b['kind'] == 'heading'),
        'tables': sum(1 for b in blocks if b['kind'] == 'table'),
        'figures_visio': builder.ole_count,
        'figures_png': builder.png_count,
        'math_omml': builder.math_omml,
        'math_fallback': builder.math_fallback,
        'section_bookmarks': len(builder.section_bookmarks),
        'page_ref_items': builder.page_ref_items,
        'page_ref_fields': builder.page_ref_fields,
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        prog='build_docx.py',
        description='可配置投标技术方案 Markdown → Word (.docx) 生成器（支持 1 列 2 行图框、Visio OLE 与 OMML 公式）。',
    )
    parser.add_argument('md', help='输入 Markdown 文件路径')
    parser.add_argument('-o', '--output', default='', help='输出 .docx 路径（默认与输入同目录同名）')
    parser.add_argument('--style', default='', help='自定义排版样式 JSON（覆盖默认格式配置）')
    parser.add_argument('--vsdx-dir', default='', help='Visio .vsdx 文件所在目录（留空则自动查找 vsdx/ 或图同目录）')
    parser.add_argument('--embed-mode', choices=('auto', 'visio', 'png'), default='',
                        help='图嵌入模式：auto（有 .vsdx 嵌 Visio、无则嵌 PNG）、visio、png（默认读取样式配置）')
    parser.add_argument('--ui-prefix', default='ui-', help='界面原型截图前缀（自动以 PNG 嵌入），默认 ui-')
    parser.add_argument('--include-toc', action='store_true', help='若源 Markdown 未写 ## 目录，自动在正文前插入不计页数的三级目录节')
    args = parser.parse_args()

    md_path = Path(args.md).resolve()
    if not md_path.is_file():
        print(f'错误：找不到输入文档 {md_path}', file=sys.stderr)
        sys.exit(2)
    out_path = Path(args.output).resolve() if args.output else md_path.with_suffix('.docx')
    cfg = load_style(args.style or None)
    embed_mode = args.embed_mode or cfg['figure_table'].get('embed_mode', 'auto')
    vsdx_dir = Path(args.vsdx_dir).resolve() if args.vsdx_dir else None

    try:
        stats = build(md_path, out_path, cfg, vsdx_dir, embed_mode, args.ui_prefix, include_toc=args.include_toc)
    except Exception as err:
        print(f'生成失败：{err}', file=sys.stderr)
        sys.exit(1)

    extra_ref = (
        f' | 节书签 {stats["section_bookmarks"]} 对，偏离表页码引用 {stats["page_ref_items"]} 项（PAGEREF 域 {stats["page_ref_fields"]} 个）'
        if stats['page_ref_fields']
        else f' | 节书签 {stats["section_bookmarks"]} 对'
        if stats['section_bookmarks']
        else ''
    )
    print(
        f'已生成 {out_path}\n'
        f'  标题 {stats["headings"]} | 数据表 {stats["tables"]} | '
        f'图（Visio OLE {stats["figures_visio"]}，PNG {stats["figures_png"]}）| '
        f'公式（OMML {stats["math_omml"]}，原文回退 {stats["math_fallback"]}）{extra_ref}'
    )


if __name__ == '__main__':
    main()
