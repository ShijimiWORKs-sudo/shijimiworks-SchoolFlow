"""Generate fictional Japanese print fixtures only; never reads a user's documents."""
from pathlib import Path
import hashlib
import json
import shutil
from PIL import Image, ImageDraw, ImageFont, ImageEnhance
from reportlab.pdfgen import canvas
from reportlab.lib.utils import ImageReader

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'apps/mobile/assets/parent-test'
OUT.mkdir(parents=True, exist_ok=True)
FONT = Path('C:/Windows/Fonts/meiryo.ttc')
if not FONT.exists():
    raise SystemExit('Run fixture generation on Windows with the Japanese Meiryo font installed.')
PAGES = [
    ['お試し用プリント（架空の学校）', '令和9年1月22日（金）授業参観', '午後2時から午後3時まで', '場所：体育館',
     '参加票は令和9年1月18日までに提出', '持ち物：上履き、筆記用具（当日持参）', '教材費500円は令和9年1月20日までに支払い',
     '雨天の場合は延期', '実在する学校・児童の情報は含みません。'],
    ['お試し用プリント（架空の学校）', '日程変更のお知らせ', '授業参観を変更します', '令和9年1月23日（金）午後2時',
     '集合時間：午後1時45分', '場所：体育館', '曜日と日付が一致しない確認用の資料です。'],
    ['お試し用プリント（架空の学校）', '中止のお知らせ', '令和9年2月5日の遠足は中止です',
     '次回の日程は未定です。', '原文の確認をしてから予定を変更してください。'],
]

def page(lines):
    image = Image.new('RGB', (1240, 1754), 'white')
    draw = ImageDraw.Draw(image)
    draw.rectangle((65, 65, 1175, 77), fill='#20594c')
    for index, line in enumerate(lines):
        draw.text((70, 120 + index * 108), line, font=ImageFont.truetype(str(FONT), 41 if index else 44), fill='#183e37' if index == 0 else 'black')
    draw.text((70, 1660), 'SchoolFlow / 合成資料のみ', font=ImageFont.truetype(str(FONT), 26), fill='#68766c')
    return image

images = [page(lines) for lines in PAGES]
images[0].save(OUT / 'parent-notice.png')
images[0].save(OUT / 'parent-notice.jpg', quality=91)
ImageEnhance.Brightness(images[0]).enhance(0.24).save(OUT / 'parent-dark.png')
images[0].rotate(8, resample=Image.Resampling.BICUBIC, fillcolor='white').save(OUT / 'parent-tilted.png')
images[0].resize((310, 439), Image.Resampling.LANCZOS).save(OUT / 'parent-small.png')
pdf = canvas.Canvas(str(OUT / 'parent-notice.pdf'), pagesize=(620, 877), invariant=1)
pdf.setTitle('SchoolFlow synthetic Japanese test print')
for image in images:
    pdf.drawImage(ImageReader(image), 0, 0, width=620, height=877)
    pdf.showPage()
pdf.save()
names = ['parent-notice.png', 'parent-notice.jpg', 'parent-notice.pdf', 'parent-dark.png', 'parent-tilted.png', 'parent-small.png']
manifest = {'syntheticOnly': True, 'pages': [{'pageNumber': i + 1, 'text': '\n'.join(lines)} for i, lines in enumerate(PAGES)],
            'files': [{'name': name, 'bytes': (OUT/name).stat().st_size, 'sha256': hashlib.sha256((OUT/name).read_bytes()).hexdigest()} for name in names]}
(OUT / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
for relative in ['android/src/main/assets/schoolflow-test', 'ios/Resources/schoolflow-test']:
    target = ROOT / 'apps/mobile/modules/schoolflow-device' / relative
    target.mkdir(parents=True, exist_ok=True)
    for name in names:
        shutil.copyfile(OUT/name, target/name)
print(json.dumps({'synthetic_files': len(names), 'pdf_pages': len(PAGES), 'output': str(OUT)}, ensure_ascii=False))
