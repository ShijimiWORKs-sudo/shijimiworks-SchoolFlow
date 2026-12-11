"""Render the parent-facing Markdown guide with actual synthetic UI screenshots.

Uses the isolated .local/parent-tools environment. Never substitutes mock screenshots.
"""
from pathlib import Path
import re
from html import escape
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Image, KeepTogether
from reportlab.lib.units import mm
from PIL import Image as PillowImage

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / 'docs'
FONT = Path('C:/Windows/Fonts/meiryo.ttc')
pdfmetrics.registerFont(TTFont('MeiryoParent', str(FONT), subfontIndex=0))
pdfmetrics.registerFontFamily('MeiryoParent',normal='MeiryoParent',bold='MeiryoParent',italic='MeiryoParent',boldItalic='MeiryoParent')
base = dict(fontName='MeiryoParent', wordWrap='CJK', textColor=colors.HexColor('#172f38'))
body = ParagraphStyle('body', **base, fontSize=10.5, leading=17, spaceAfter=8, allowWidows=0, allowOrphans=0)
title = ParagraphStyle('title', **base, fontSize=22, leading=31, spaceAfter=20)
heading = ParagraphStyle('heading', **base, fontSize=15, leading=23, spaceBefore=13, spaceAfter=10, keepWithNext=True)
caption = ParagraphStyle('caption', **base, fontSize=9, leading=14, alignment=TA_CENTER, spaceAfter=12)

def markup(text):
    links = []
    published = 'https://shijimiworks-sudo.github.io/shijimiworks-SchoolFlow/parent-beta/'
    targets = {'PARENT_CALENDAR_SETUP.md': 'calendar.html', 'PARENT_TEST_QUESTIONNAIRE.md': 'questionnaire.html'}
    def link(match):
        label, target = match.groups()
        if target in targets:
            target = published + targets[target]
        if not target.startswith('https://'):
            return label
        links.append('<link href="' + escape(target, quote=True) + '" color="#17624c"><u>' + escape(label) + '</u></link>')
        return f'LINKPLACEHOLDER{len(links)-1}END'
    text = re.sub(r'\[([^\]]+)\]\(([^)]+)\)', link, text)
    text = re.sub(r'\*\*(.+?)\*\*', r'<b>\1</b>', escape(text.replace('`', '')))
    for index, value in enumerate(links):
        text = text.replace(f'LINKPLACEHOLDER{index}END', value)
    return text

def footer(canvas, doc):
    canvas.saveState()
    canvas.setStrokeColor(colors.HexColor('#c5d9d1'))
    canvas.line(18*mm, 17*mm, 192*mm, 17*mm)
    canvas.setFont('MeiryoParent', 8)
    canvas.setFillColor(colors.HexColor('#47645b'))
    canvas.drawString(18*mm, 11*mm, 'SchoolFlow / 保護者向けテスト手順書 / 2026-12-11')
    canvas.drawRightString(192*mm, 11*mm, str(doc.page))
    canvas.restoreState()

def main():
    source = (DOCS / 'PARENT_TEST_GUIDE.md').read_text(encoding='utf-8-sig')
    if '掲載予定' in source or '実機画像を掲載予定' in source:
        raise SystemExit('Replace screenshot placeholders with verified actual synthetic screenshots first.')
    flow = []
    images = 0
    for block in re.split(r'\n\s*\n', source.strip()):
        match = re.fullmatch(r'!\[([^\]]*)\]\(([^)]+)\)', block.strip())
        if match:
            path = (DOCS / match[2]).resolve()
            if DOCS.resolve() not in path.parents or not path.is_file():
                raise ValueError('Guide screenshot must exist inside docs')
            with PillowImage.open(path) as image:
                width, height = image.size
            scale = min(78*mm/width, 145*mm/height)
            flow.append(KeepTogether([Image(str(path), width*scale, height*scale), Paragraph(markup(match[1]), caption)]))
            images += 1
        elif block.startswith('# '):
            flow.append(Paragraph(markup(block[2:]), title))
        elif block.startswith('## '):
            flow.append(Paragraph(markup(block[3:]), heading))
        else:
            text = '<br/>'.join(markup(line) for line in block.splitlines())
            flow.append(Paragraph(text, body))
    if images < 4:
        raise ValueError('Four actual UI screenshots are required for this guide')
    output = DOCS / 'PARENT_TEST_GUIDE.pdf'
    SimpleDocTemplate(str(output), pagesize=A4, rightMargin=18*mm, leftMargin=18*mm,
                      topMargin=18*mm, bottomMargin=23*mm,
                      title='SchoolFlow 保護者向けテスト手順書', author='SchoolFlow').build(flow, onFirstPage=footer, onLaterPages=footer)
    print(output)

if __name__ == '__main__':
    main()
