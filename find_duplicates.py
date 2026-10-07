"""Encontra imagens duplicadas entre uma pasta de referência e uma pasta nova.

Uso:
    python find_duplicates.py dataset/images/all dataset/images/teste
    python find_duplicates.py dataset/images/all dataset/images/teste --threshold 8

- Duplicata exata: mesmo SHA-256 (arquivo idêntico byte a byte).
- Quase duplicata: dHash perceptual com distância de Hamming <= threshold
  (pega a mesma foto redimensionada, recomprimida, convertida jpg/png etc.).
"""
import argparse
import hashlib
import sys
from pathlib import Path

from PIL import Image, ImageOps

EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp", ".tif", ".tiff"}

try:  # suporte a fotos de iPhone (.heic)
    from pillow_heif import register_heif_opener
    register_heif_opener()
    EXTS |= {".heic", ".heif"}
except ImportError:
    print("[aviso] pillow-heif não instalado; arquivos .heic serão ignorados", file=sys.stderr)


def list_images(folder):
    return sorted(p for p in Path(folder).rglob("*") if p.suffix.lower() in EXTS)


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def dhash(path, size=16):
    with Image.open(path) as img:
        img = ImageOps.exif_transpose(img).convert("L").resize((size + 1, size), Image.LANCZOS)
        px = img.tobytes()
    bits = 0
    for row in range(size):
        for col in range(size):
            left = px[row * (size + 1) + col]
            right = px[row * (size + 1) + col + 1]
            bits = (bits << 1) | (left > right)
    return bits


def index(paths):
    out = {}
    for p in paths:
        try:
            out[p] = (sha256(p), dhash(p))
        except Exception as e:
            print(f"[erro] não consegui ler {p}: {e}", file=sys.stderr)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("reference", help="pasta com as imagens já existentes (ex: dataset/images/all)")
    ap.add_argument("new", help="pasta com as imagens novas (ex: dataset/images/teste)")
    ap.add_argument("--threshold", type=int, default=10,
                    help="distância máxima de Hamming (de 256 bits) para considerar quase duplicata")
    args = ap.parse_args()

    new_paths = list_images(args.new)
    new_set = {p.resolve() for p in new_paths}
    # se a pasta nova estiver dentro da referência, não compara a imagem com ela mesma
    ref = index(p for p in list_images(args.reference) if p.resolve() not in new_set)
    new = index(new_paths)
    print(f"Referência: {len(ref)} imagens | Novas: {len(new)} imagens\n")

    ref_by_sha = {}
    for p, (s, _) in ref.items():
        ref_by_sha.setdefault(s, []).append(p)

    exact, near = [], []
    new_items = list(new.items())
    for i, (p, (s, d)) in enumerate(new_items):
        # contra a pasta de referência
        if s in ref_by_sha:
            exact.extend((p, r) for r in ref_by_sha[s])
            continue
        for r, (_, rd) in ref.items():
            dist = bin(d ^ rd).count("1")
            if dist <= args.threshold:
                near.append((p, r, dist))
        # dentro da própria pasta nova
        for q, (qs, qd) in new_items[i + 1:]:
            if qs == s:
                exact.append((p, q))
            else:
                dist = bin(d ^ qd).count("1")
                if dist <= args.threshold:
                    near.append((p, q, dist))

    print(f"== Duplicatas exatas (SHA-256): {len(exact)}")
    for a, b in exact:
        print(f"  {a}  ==  {b}")
    print(f"\n== Quase duplicatas (dHash, distância <= {args.threshold}): {len(near)}")
    for a, b, dist in sorted(near, key=lambda x: x[2]):
        print(f"  [{dist:3d}] {a}  ~  {b}")

    dup_new = {a for a, _ in exact} | {a for a, _, _ in near}
    print(f"\nImagens novas com alguma duplicata: {len(dup_new)} de {len(new)}")


if __name__ == "__main__":
    main()
