#!/usr/bin/env python3
"""
Génère les guides PDF de présentation (FR, EN, PT, SW, AR) à partir de scripts/guide/guide-content.py.

Usage :
  python3 scripts/build-guide-pdf.py --fonts DIR --out web/public/documents

DIR doit contenir NotoSans_400Regular.ttf, NotoSans_700Bold.ttf,
NotoSansArabic_400Regular.ttf et NotoSansArabic_700Bold.ttf (paquet npm
@expo-google-fonts/noto-sans et @expo-google-fonts/noto-sans-arabic).
Dépendances Python : reportlab, arabic-reshaper, python-bidi.
"""
import argparse
import importlib.util
import os
import sys
from xml.sax.saxutils import escape

import arabic_reshaper
from bidi.algorithm import get_display
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle,
)
from reportlab.pdfbase.pdfmetrics import registerFontFamily

HERE = os.path.dirname(os.path.abspath(__file__))
INK = colors.HexColor('#082b62')
BODY = colors.HexColor('#24445f')
GREEN = colors.HexColor('#008d50')
LINE = colors.HexColor('#dce9f2')
TINT = colors.HexColor('#eef7fc')
NOTE = colors.HexColor('#edf7f3')


def load_content():
    spec = importlib.util.spec_from_file_location('guide_content', os.path.join(HERE, 'guide', 'guide-content.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.GUIDE


def register_fonts(fonts_dir):
    pdfmetrics.registerFont(TTFont('Sans', os.path.join(fonts_dir, 'NotoSans_400Regular.ttf')))
    pdfmetrics.registerFont(TTFont('Sans-Bold', os.path.join(fonts_dir, 'NotoSans_700Bold.ttf')))
    pdfmetrics.registerFont(TTFont('Arabic', os.path.join(fonts_dir, 'NotoSansArabic_400Regular.ttf')))
    pdfmetrics.registerFont(TTFont('Arabic-Bold', os.path.join(fonts_dir, 'NotoSansArabic_700Bold.ttf')))
    registerFontFamily('Sans', normal='Sans', bold='Sans-Bold', italic='Sans', boldItalic='Sans-Bold')
    registerFontFamily('Arabic', normal='Arabic', bold='Arabic-Bold', italic='Arabic', boldItalic='Arabic-Bold')


class Text:
    """Met en forme un texte : pour l'arabe, formes jointes et sens de lecture RTL."""

    def __init__(self, rtl):
        self.rtl = rtl

    def __call__(self, value):
        value = str(value)
        if self.rtl:
            value = get_display(arabic_reshaper.reshape(value))
        return escape(value)


def styles_for(rtl):
    family = 'Arabic' if rtl else 'Sans'
    bold = 'Arabic-Bold' if rtl else 'Sans-Bold'
    align = TA_RIGHT if rtl else TA_LEFT
    base = dict(fontName=family, textColor=BODY, alignment=align, leading=16)
    return {
        'body': ParagraphStyle('body', fontSize=10.5, spaceAfter=4, **base),
        'eyebrow': ParagraphStyle('eyebrow', fontName=bold, fontSize=9, textColor=GREEN, alignment=align, leading=12, spaceAfter=4),
        'h1': ParagraphStyle('h1', fontName=bold, fontSize=30, textColor=INK, alignment=align, leading=36, spaceAfter=6),
        'h2': ParagraphStyle('h2', fontName=bold, fontSize=20, textColor=INK, alignment=align, leading=26, spaceAfter=8),
        'h3': ParagraphStyle('h3', fontName=bold, fontSize=12.5, textColor=INK, alignment=align, leading=17, spaceBefore=6, spaceAfter=3),
        'card_title': ParagraphStyle('card_title', fontName=bold, fontSize=11, textColor=INK, alignment=align, leading=15, spaceAfter=2),
        'card_text': ParagraphStyle('card_text', fontName=family, fontSize=9.5, textColor=BODY, alignment=align, leading=14),
        'lead': ParagraphStyle('lead', fontName=family, fontSize=14, textColor=BODY, alignment=align, leading=20, spaceAfter=10),
        'small': ParagraphStyle('small', fontName=family, fontSize=9, textColor=BODY, alignment=align, leading=13),
        'note': ParagraphStyle('note', fontName=family, fontSize=9.5, textColor=BODY, alignment=align, leading=14),
        'brand': ParagraphStyle('brand', fontName=bold, fontSize=11, textColor=colors.HexColor('#07519b'), alignment=align, leading=14),
    }


def cards_table(cards, st, text, rtl, width):
    """Cartes en deux colonnes ; en arabe, l'ordre des colonnes est inversé (droite à gauche)."""
    cell_width = width / 2
    cells = [[Paragraph(text(title), st['card_title']), Paragraph(text(body), st['card_text'])] for title, body in cards]
    grid = []
    for i in range(0, len(cells), 2):
        row = [cells[i], cells[i + 1] if i + 1 < len(cells) else ''] 
        if rtl:
            row = row[::-1]
        grid.append(row)
    table = Table(grid, colWidths=[cell_width, cell_width])
    table.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('LEFTPADDING', (0, 0), (-1, -1), 6), ('RIGHTPADDING', (0, 0), (-1, -1), 6),
        ('TOPPADDING', (0, 0), (-1, -1), 6), ('BOTTOMPADDING', (0, 0), (-1, -1), 8),
        ('LINEBELOW', (0, 0), (-1, -1), 0.6, LINE),
        ('LINEAFTER', (0, 0), (0, -1), 0.6, LINE),
    ]))
    return table


def build(lang, data, out_dir, fonts_dir):
    rtl = data['dir'] == 'rtl'
    text = Text(rtl)
    st = styles_for(rtl)
    width = A4[0] - 2 * 20 * mm
    story = []
    ui = data['ui']

    # Couverture
    story.append(Spacer(1, 30 * mm))
    story.append(Paragraph(text('School Net Academy'), st['brand']))
    story.append(Spacer(1, 10 * mm))
    story.append(Paragraph(text(ui['label']), st['eyebrow']))
    story.append(Spacer(1, 4 * mm))
    story.append(Paragraph(text(data['cover']['title1']), st['h1']))
    story.append(Paragraph(text(data['cover']['title2']), st['h1']))
    story.append(Spacer(1, 6 * mm))
    story.append(Paragraph(text(data['cover']['lead']), st['lead']))
    story.append(Paragraph(text(data['cover']['audience']), st['body']))
    story.append(Spacer(1, 14 * mm))
    story.append(Paragraph(text(ui['site']), st['small']))
    story.append(PageBreak())

    for index, chapter in enumerate(data['chapters']):
        story.append(Paragraph(text(chapter['eyebrow']), st['eyebrow']))
        story.append(Paragraph(text(chapter['title']), st['h2']))
        for kind, payload in chapter['blocks']:
            if kind == 'p':
                story.append(Paragraph(text(payload), st['body']))
            elif kind == 'h':
                story.append(Paragraph(text(payload), st['h3']))
            elif kind == 'cards':
                story.append(cards_table(payload, st, text, rtl, width))
                story.append(Spacer(1, 3 * mm))
            elif kind == 'list':
                for item in payload:
                    bullet = '•'
                    line = Paragraph(f"{text(bullet)}&nbsp;&nbsp;{text(item)}", st['body'])
                    story.append(line)
            elif kind == 'note':
                note = Table([[Paragraph(text(payload), st['note'])]], colWidths=[width])
                note.setStyle(TableStyle([
                    ('BACKGROUND', (0, 0), (-1, -1), NOTE),
                    ('LINEBEFORE' if not rtl else 'LINEAFTER', (0, 0), (0, 0), 2.5, GREEN),
                    ('LEFTPADDING', (0, 0), (-1, -1), 8), ('RIGHTPADDING', (0, 0), (-1, -1), 8),
                    ('TOPPADDING', (0, 0), (-1, -1), 6), ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
                ]))
                story.append(Spacer(1, 2 * mm))
                story.append(note)
        if index < len(data['chapters']) - 1:
            story.append(PageBreak())

    out_path = os.path.join(out_dir, data['file'])

    def footer(canvas, doc):
        canvas.saveState()
        canvas.setStrokeColor(LINE)
        canvas.line(20 * mm, 16 * mm, A4[0] - 20 * mm, 16 * mm)
        canvas.setFont('Arabic' if rtl else 'Sans', 8.5)
        canvas.setFillColor(BODY)
        label = text(ui['footer'])
        number = str(doc.page)
        if rtl:
            # Le texte arabe est déjà dans son sens d'affichage : on l'aligne à droite.
            canvas.drawRightString(A4[0] - 20 * mm, 10 * mm, get_display(arabic_reshaper.reshape(ui['footer'])))
            canvas.drawString(20 * mm, 10 * mm, number)
        else:
            canvas.drawString(20 * mm, 10 * mm, f"{ui['footer']}")
            canvas.drawRightString(A4[0] - 20 * mm, 10 * mm, number)
        canvas.restoreState()

    doc = SimpleDocTemplate(
        out_path, pagesize=A4, leftMargin=20 * mm, rightMargin=20 * mm, topMargin=20 * mm, bottomMargin=22 * mm,
        title=f"School Net Academy — {lang.upper()}", author='School Net Academy', subject='Guide de présentation',
    )
    doc.build(story, onFirstPage=lambda c, d: None, onLaterPages=footer)
    return out_path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--fonts', required=True)
    parser.add_argument('--out', required=True)
    parser.add_argument('--lang', action='append', help='limiter aux langues données (répétable)')
    args = parser.parse_args()
    os.makedirs(args.out, exist_ok=True)
    register_fonts(args.fonts)
    guide = load_content()
    for lang, data in guide.items():
        if args.lang and lang not in args.lang:
            continue
        path = build(lang, data, args.out, args.fonts)
        print(f'{lang}: {path} ({os.path.getsize(path)} octets)')


if __name__ == '__main__':
    sys.exit(main())
