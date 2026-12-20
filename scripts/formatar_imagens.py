"""
Formata imagens novas para o pool do dataset.

O que faz:
  1. Auto-orienta via tag EXIF (evita caixas desalinhadas no treino)
  2. Converte HEIC/PNG/WEBP/BMP -> JPG
  3. Renomeia para img_NNNN.jpg continuando a numeracao do pool
  4. Descarta duplicatas por hash perceptual (dHash), que pega a mesma foto
     mesmo recomprimida, redimensionada ou convertida (ex: HEIC -> JPG)
  5. Renomeia a label YOLO (.txt) junto com a imagem, se existir
  6. Registra tudo em mapeamento.csv

Os metadados sao mantidos, inclusive a localizacao GPS: quem envia pelo portal
autoriza que eles sejam publicados junto com a foto. Na recodificacao, o EXIF, o
XMP e o perfil de cor vao para o JPG novo (so a orientacao sai, ja aplicada aos pixels).

Imagens que ja tem label NAO sao reorientadas nem recodificadas: o JPG e copiado
byte a byte (pixels e EXIF intactos), para as caixas continuarem alinhadas.

Uso:
  python scripts/formatar_imagens.py <pasta_de_entrada>
  python scripts/formatar_imagens.py <pasta_de_entrada> --mover
  python scripts/formatar_imagens.py dataset/images/all --mover     (padroniza o pool no lugar)
  python scripts/formatar_imagens.py <pasta_de_entrada> --inicio 50 --limiar 8

  --mover   apaga o original (e sua label) depois de salvo; duplicatas sem label
            tambem sao apagadas. Obrigatorio quando a entrada e o proprio pool.

HEIC: requer 'pip install pillow-heif'. Se nao instalado, arquivos .heic sao pulados com aviso.
"""

import sys, csv, re, shutil, argparse
from pathlib import Path
from PIL import Image, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from config import ROOT, IMAGES_DIR, LABELS_DIR

POOL_DIR      = IMAGES_DIR / 'all'
POOL_LABELS   = LABELS_DIR / 'all'
MAPEAMENTO    = ROOT / 'mapeamento.csv'
QUALIDADE_JPG = 95
LIMIAR_DHASH  = 10   # distancia de Hamming maxima (de 256 bits) para ser duplicata
PADRAO_NOME   = re.compile(r'^img_\d{4}\.jpg$')

EXTENSOES = {'.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tiff', '.tif'}

try:
    import pillow_heif
    pillow_heif.register_heif_opener()
    EXTENSOES.add('.heic')
    EXTENSOES.add('.heif')
    _heic_ok = True
except ImportError:
    _heic_ok = False


def _dhash(img: Image.Image, tamanho: int = 16) -> int:
    cinza = img.convert('L').resize((tamanho + 1, tamanho), Image.LANCZOS)
    px = cinza.tobytes()
    bits = 0
    for lin in range(tamanho):
        for col in range(tamanho):
            i = lin * (tamanho + 1) + col
            bits = (bits << 1) | (px[i] > px[i + 1])
    return bits


def _distancia(a: int, b: int) -> int:
    return bin(a ^ b).count('1')


def _listar_imagens(pasta: Path) -> list[Path]:
    return sorted(p for p in pasta.iterdir() if p.is_file() and p.suffix.lower() in EXTENSOES)


def _proximo_numero(pool_dir: Path, labels_dir: Path) -> int:
    # considera tambem as labels, para uma imagem nova nunca herdar uma label orfa
    # regex em vez de glob: no Windows o glob ignora maiusculas e pegaria IMG_9094.jpg
    nomes = [f.stem for f in pool_dir.iterdir()] + [f.stem for f in labels_dir.iterdir()]
    numeros = [int(s[4:]) for s in nomes if re.fullmatch(r'img_\d{4}', s)]
    return max(numeros, default=0) + 1


def _metadados(img: Image.Image) -> dict:
    """EXIF, XMP e perfil de cor da imagem, para gravar no JPG novo."""
    info = img.info
    return {k: info[c] for k, c in (('exif', 'exif'), ('xmp', 'xmp'), ('icc_profile', 'icc_profile'))
            if info.get(c)}


def _abrir_e_orientar(src: Path) -> Image.Image | None:
    try:
        img = Image.open(src)
        img = ImageOps.exif_transpose(img)
        if img.mode != 'RGB':
            img = img.convert('RGB')
        return img
    except Exception as e:
        print(f"  AVISO: nao foi possivel processar {src.name}: {e}")
        return None


def _hashes_existentes(pool_dir: Path) -> dict[Path, int]:
    """Retorna {caminho: dhash} para TODAS as imagens ja no pool (qualquer nome)."""
    hashes = {}
    for p in _listar_imagens(pool_dir):
        img = _abrir_e_orientar(p)
        if img is not None:
            hashes[p.resolve()] = _dhash(img)
    return hashes


def _duplicata(src: Path, h: int, hashes: dict[Path, int], limiar: int) -> tuple[Path, int] | None:
    melhor = None
    for p, ph in hashes.items():
        if p == src.resolve():
            continue
        d = _distancia(h, ph)
        if d <= limiar and (melhor is None or d < melhor[1]):
            melhor = (p, d)
    return melhor


def _carregar_mapeamento_existente() -> list[dict]:
    if not MAPEAMENTO.exists():
        return []
    with open(MAPEAMENTO, newline='', encoding='utf-8') as f:
        return list(csv.DictReader(f))


def _origem(src: Path) -> str:
    """Pasta e nome do arquivo de origem ('cavidades/IMG_1234.jpg'): mostra de onde
    a foto veio sem publicar o caminho da máquina (que traz o nome de usuário)."""
    return f'{src.parent.name}/{src.name}' if src.parent.name else src.name


def _salvar_mapeamento(linhas: list[dict]) -> None:
    campos = ['original', 'nome_anterior', 'nome_novo', 'obs']
    with open(MAPEAMENTO, 'w', newline='', encoding='utf-8') as f:
        w = csv.DictWriter(f, fieldnames=campos)
        w.writeheader()
        w.writerows(linhas)


def formatar(pasta_entrada: Path, inicio: int | None = None, mover: bool = False,
             labels_entrada: Path | None = None, limiar: int = LIMIAR_DHASH) -> None:
    if not pasta_entrada.exists():
        print(f"ERRO: pasta nao encontrada: {pasta_entrada}")
        sys.exit(1)

    no_lugar = pasta_entrada.resolve() == POOL_DIR.resolve()
    if no_lugar and not mover:
        print("ERRO: a entrada e o proprio pool; use --mover para renomear no lugar")
        print("      (sem --mover cada imagem ficaria duplicada).")
        sys.exit(1)

    POOL_DIR.mkdir(parents=True, exist_ok=True)
    POOL_LABELS.mkdir(parents=True, exist_ok=True)
    if labels_entrada is None:
        labels_entrada = POOL_LABELS if no_lugar else pasta_entrada

    if not _heic_ok:
        print("AVISO: pillow-heif nao instalado — arquivos .heic serao ignorados.")
        print("       Para suporte HEIC: pip install pillow-heif\n")

    print(f"Pool destino : {POOL_DIR}")
    print(f"Fonte        : {pasta_entrada}")
    print(f"Labels fonte : {labels_entrada}")
    print(f"Modo         : {'mover (apaga originais)' if mover else 'copiar'}")

    candidatos = _listar_imagens(pasta_entrada)
    if no_lugar:
        candidatos = [p for p in candidatos if not PADRAO_NOME.match(p.name)]

    if not candidatos:
        print("Nenhuma imagem para formatar na pasta de entrada.")
        return

    print(f"Imagens a formatar: {len(candidatos)}\n")
    print("Calculando hashes do pool existente...")
    hashes = _hashes_existentes(POOL_DIR)
    print(f"  {len(hashes)} imagens ja no pool\n")

    contador = inicio if inicio is not None else _proximo_numero(POOL_DIR, POOL_LABELS)
    mapeamento = _carregar_mapeamento_existente()

    adicionadas = duplicatas = erros = 0
    revisar = []

    for src in candidatos:
        img = _abrir_e_orientar(src)
        if img is None:
            erros += 1
            continue

        h = _dhash(img)
        label_src = labels_entrada / f'{src.stem}.txt'
        tem_label = label_src.exists()

        dup = _duplicata(src, h, hashes, limiar)
        if dup is not None:
            existente, dist = dup
            obs = f'DUPLICATA (dist {dist})'
            if mover and not tem_label:
                src.unlink()
                hashes.pop(src.resolve(), None)
                obs += ', apagada'
            elif tem_label:
                revisar.append(f'{src.name} ~ {existente.name} (tem label, revisar manualmente)')
                obs += ', tem label, mantida'
            print(f"  DUP  {src.name} -> ja existe como {existente.name} (dist {dist})")
            mapeamento.append({
                'original':      _origem(src),
                'nome_anterior': src.name,
                'nome_novo':     existente.name,
                'obs':           obs,
            })
            duplicatas += 1
            continue

        nome_novo = f'img_{contador:04d}.jpg'
        destino   = POOL_DIR / nome_novo
        label_dst = POOL_LABELS / f'img_{contador:04d}.txt'
        if destino.exists() or label_dst.exists():
            print(f"ERRO: {nome_novo} (ou sua label) ja existe no pool; use outro --inicio.")
            break

        obs = ''
        try:
            if tem_label:
                # nao reorienta: as caixas foram anotadas sobre o arquivo como ele esta
                if src.suffix.lower() in {'.jpg', '.jpeg'}:
                    shutil.copy2(src, destino)
                else:
                    with Image.open(src) as bruto:
                        bruto.convert('RGB').save(destino, 'JPEG', quality=QUALIDADE_JPG,
                                                  **_metadados(bruto))
            else:
                # exif_transpose ja tirou a orientacao do EXIF, agora aplicada aos pixels
                img.save(destino, 'JPEG', quality=QUALIDADE_JPG, optimize=True, **_metadados(img))
            with Image.open(destino) as conferir:
                conferir.verify()
        except Exception as e:
            print(f"  ERRO {src.name}: nao entrou no pool ({e})")
            destino.unlink(missing_ok=True)
            erros += 1
            continue
        if tem_label:
            shutil.copy2(label_src, label_dst)
            obs = 'label renomeada'

        if mover:
            src.unlink()
            hashes.pop(src.resolve(), None)
            if tem_label and label_src.resolve() != label_dst.resolve():
                label_src.unlink()
        hashes[destino.resolve()] = h

        mapeamento.append({
            'original':      _origem(src),
            'nome_anterior': src.name,
            'nome_novo':     nome_novo,
            'obs':           obs,
        })

        print(f"  OK   {src.name} -> {nome_novo}{'  (+ label)' if tem_label else ''}")
        adicionadas += 1
        contador += 1

    _salvar_mapeamento(mapeamento)

    print(f"\n{'='*50}")
    print(f"Adicionadas : {adicionadas}")
    print(f"Duplicatas  : {duplicatas}")
    print(f"Erros       : {erros}")
    print(f"Proximo num : img_{contador:04d}.jpg")
    if revisar:
        print("\nDuplicatas com label (nao apagadas):")
        for r in revisar:
            print(f"  {r}")
    print(f"mapeamento.csv atualizado: {MAPEAMENTO}")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Formata imagens para o pool do dataset.')
    parser.add_argument('entrada', type=Path, help='Pasta com as imagens brutas')
    parser.add_argument('--inicio', type=int, default=None,
                        help='Numero inicial da numeracao (padrao: proximo disponivel no pool)')
    parser.add_argument('--mover', action='store_true',
                        help='Apaga o original (e sua label) depois de salvo no pool')
    parser.add_argument('--labels', type=Path, default=None,
                        help='Pasta das labels das imagens de entrada '
                             '(padrao: a propria pasta de entrada, ou dataset/labels/all no modo no lugar)')
    parser.add_argument('--limiar', type=int, default=LIMIAR_DHASH,
                        help=f'Distancia maxima do dHash para considerar duplicata (padrao {LIMIAR_DHASH})')
    args = parser.parse_args()
    formatar(args.entrada, args.inicio, args.mover, args.labels, args.limiar)
