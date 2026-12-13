"""
Formata imagens novas para o pool do dataset.

O que faz:
  1. Auto-orienta via tag EXIF (evita caixas desalinhadas no treino)
  2. Converte HEIC/PNG/WEBP/BMP -> JPG
  3. Renomeia para img_NNNN.jpg continuando a numeracao do pool
  4. Descarta duplicatas por hash perceptual (dHash), que pega a mesma foto
     mesmo recomprimida, redimensionada ou convertida (ex: HEIC -> JPG)
  5. Renomeia a label YOLO (.txt) junto com a imagem, se existir
  6. Apaga a localizacao GPS, porque o dataset e publico. Se nao conseguir, a foto
     e recusada. A pasta de entrada nao e alterada: sem --mover, o original continua
     la COM o GPS, entao nao a versione
  7. Registra tudo em mapeamento.csv

Imagens que ja tem label NAO sao reorientadas nem recodificadas: so o GPS e apagado
(pixels, orientacao e data do EXIF intactos), para as caixas continuarem alinhadas.

Uso:
  python scripts/formatar_imagens.py <pasta_de_entrada>
  python scripts/formatar_imagens.py <pasta_de_entrada> --mover
  python scripts/formatar_imagens.py dataset/images/all --mover     (padroniza o pool no lugar)
  python scripts/formatar_imagens.py <pasta_de_entrada> --inicio 50 --limiar 8

  --mover   apaga o original (e sua label) depois de salvo; duplicatas sem label
            tambem sao apagadas. Obrigatorio quando a entrada e o proprio pool.

HEIC: requer 'pip install pillow-heif'. Se nao instalado, arquivos .heic sao pulados com aviso.
"""

import sys, csv, io, re, shutil, struct, argparse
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


# ---------------------------------------------------------------- localizacao GPS

_TAM_TIPO = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8}
_XMP_GPS  = re.compile(rb'(exif:GPS\w+(?:="|>))([^"<]*)')


def _sem_gps(dados: bytes) -> bytes:
    """Apaga o GPS de um JPEG sem recodificar: so os bytes da localizacao mudam."""
    d, i = bytearray(dados), 0
    while (i := d.find(b'Exif\0\0', i)) >= 0:   # ha mais de um se o JPEG traz imagens embutidas
        i += 6
        ordem = {b'II': '<', b'MM': '>'}.get(bytes(d[i:i + 2]))
        if ordem is None:
            continue

        def ler(fmt: str, pos: int) -> tuple:
            return struct.unpack_from(ordem + fmt, d, pos)

        ifd = i + ler('I', i + 4)[0]
        n = ler('H', ifd)[0]
        for k in range(n):
            entrada = ifd + 2 + 12 * k
            if ler('H', entrada)[0] != 0x8825:   # ponteiro para o bloco de GPS
                continue
            gps = i + ler('I', entrada + 8)[0]
            m = ler('H', gps)[0]
            for j in range(m):                   # zera os valores guardados fora do bloco
                _, tipo, qtd = ler('HHI', gps + 2 + 12 * j)
                tam = _TAM_TIPO[tipo] * qtd
                if tam > 4:
                    pos = i + ler('I', gps + 2 + 12 * j + 8)[0]
                    if pos + tam > len(d):
                        raise ValueError('bloco de GPS corrompido')
                    d[pos:pos + tam] = bytes(tam)
            fim_gps = gps + 2 + 12 * m + 4
            if fim_gps > len(d):
                raise ValueError('bloco de GPS corrompido')
            d[gps:fim_gps] = bytes(fim_gps - gps)
            fim = ifd + 2 + 12 * n + 4           # tira o ponteiro e puxa as entradas seguintes
            d[entrada:fim] = d[entrada + 12:fim] + bytes(12)
            struct.pack_into(ordem + 'H', d, ifd, n - 1)
            break
    return _XMP_GPS.sub(lambda x: x[1] + b' ' * len(x[2]), bytes(d))


def _tem_gps(dados: bytes) -> bool:
    with Image.open(io.BytesIO(dados)) as img:
        if img.getexif().get_ifd(0x8825):
            return True
    return any(x[2].strip() for x in _XMP_GPS.finditer(dados))


def _listar_imagens(pasta: Path) -> list[Path]:
    return sorted(p for p in pasta.iterdir() if p.is_file() and p.suffix.lower() in EXTENSOES)


def _proximo_numero(pool_dir: Path, labels_dir: Path) -> int:
    # considera tambem as labels, para uma imagem nova nunca herdar uma label orfa
    # regex em vez de glob: no Windows o glob ignora maiusculas e pegaria IMG_9094.jpg
    nomes = [f.stem for f in pool_dir.iterdir()] + [f.stem for f in labels_dir.iterdir()]
    numeros = [int(s[4:]) for s in nomes if re.fullmatch(r'img_\d{4}', s)]
    return max(numeros, default=0) + 1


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

    adicionadas = duplicatas = erros = com_gps = 0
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
                'original':      str(src),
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
        if tem_label:
            # nao reorienta: as caixas foram anotadas sobre o arquivo como ele esta
            if src.suffix.lower() in {'.jpg', '.jpeg'}:
                dados = src.read_bytes()
            else:
                buf = io.BytesIO()
                with Image.open(src) as bruto:
                    bruto.convert('RGB').save(buf, 'JPEG', quality=QUALIDADE_JPG,
                                              exif=bruto.info.get('exif', b''))
                dados = buf.getvalue()
        else:
            buf = io.BytesIO()
            img.save(buf, 'JPEG', quality=QUALIDADE_JPG, optimize=True)
            dados = buf.getvalue()

        # o dataset e publico: nenhuma foto entra no pool com a localizacao
        try:
            with Image.open(src) as original:    # sem label, a recodificacao ja descarta o EXIF
                tinha_gps = bool(original.getexif().get_ifd(0x8825))
            if _tem_gps(dados):
                dados = _sem_gps(dados)
                if _tem_gps(dados):
                    raise ValueError('o GPS continuou no arquivo')
            with Image.open(io.BytesIO(dados)) as conferir:
                conferir.verify()
        except Exception as e:
            print(f"  ERRO {src.name}: nao entrou no pool, falha ao apagar o GPS ou ao conferir ({e})")
            erros += 1
            continue
        com_gps += tinha_gps

        destino.write_bytes(dados)
        if tem_label:
            shutil.copystat(src, destino)
            shutil.copy2(label_src, label_dst)
            obs = 'label renomeada'

        if mover:
            src.unlink()
            hashes.pop(src.resolve(), None)
            if tem_label and label_src.resolve() != label_dst.resolve():
                label_src.unlink()
        hashes[destino.resolve()] = h

        mapeamento.append({
            'original':      str(src),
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
    print(f"GPS apagado : {com_gps}")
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
