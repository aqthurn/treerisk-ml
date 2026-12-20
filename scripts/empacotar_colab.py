"""
Gera dataset_colab.zip com os splits treino/validacao/teste prontos para
subir no Google Colab (ou em qualquer máquina com GPU).

As fotos são reduzidas para no máximo --max px no lado maior (padrão 1600),
o que basta para treinar a 1024-1280 px e reduz o upload de ~740 MB para
algumas dezenas de MB. A orientação EXIF é aplicada antes de salvar (mesmo
referencial usado na anotação). Labels YOLO são normalizadas (0-1), então
não mudam com o redimensionamento.

Uso: python scripts/empacotar_colab.py [--max 1600]
"""
import sys, argparse, zipfile, io
from pathlib import Path

from PIL import Image, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from config import ROOT, IMAGES_DIR, LABELS_DIR, CLASSES

Image.MAX_IMAGE_PIXELS = None  # algumas fotos têm ~95 MP

ap = argparse.ArgumentParser()
ap.add_argument('--max', type=int, default=1600, help='Lado maior máximo em px')
ap.add_argument('--saida', type=Path, default=ROOT / 'dataset_colab.zip')
args = ap.parse_args()

EXTS = {'.jpg', '.jpeg', '.png'}
total = 0
with zipfile.ZipFile(args.saida, 'w', zipfile.ZIP_STORED) as z:
    for split in ['treino', 'validacao', 'teste']:
        imgs = sorted(p for p in (IMAGES_DIR / split).iterdir() if p.suffix.lower() in EXTS)
        for p in imgs:
            im = ImageOps.exif_transpose(Image.open(p)).convert('RGB')
            im.thumbnail((args.max, args.max), Image.LANCZOS)
            buf = io.BytesIO()
            im.save(buf, 'JPEG', quality=92)
            z.writestr(f'dataset/images/{split}/{p.stem}.jpg', buf.getvalue())
            lbl = LABELS_DIR / split / f'{p.stem}.txt'
            z.writestr(f'dataset/labels/{split}/{p.stem}.txt',
                       lbl.read_text() if lbl.exists() else '')
        total += len(imgs)
        print(f'{split}: {len(imgs)} imagens')
    yaml_txt = ('path: dataset\ntrain: images/treino\nval: images/validacao\n'
                'test: images/teste\nnc: %d\nnames: %s\n' % (len(CLASSES), list(CLASSES)))
    z.writestr('data_colab.yaml', yaml_txt)

print(f'\n{total} imagens -> {args.saida} ({args.saida.stat().st_size / 1e6:.0f} MB)')
