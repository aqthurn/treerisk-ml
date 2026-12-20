# CLaP-R — sinais de risco em árvores urbanas

Dataset aberto de fotos de árvores urbanas de São Paulo, anotadas com caixas em
quatro classes, e o código para treinar um detector com elas (YOLO). O nome vem
das classes: **C**avidade, **L**evantamento de pavimento, **P**oda e **R**aiz exposta.

Projeto de pesquisa da Universidade Paulista (UNIP) e da Universidade São Judas
Tadeu (USJT).

- **Enviar fotos:** <https://aqthurn.github.io/treerisk-ml/> (português e inglês)
- **Situação (dez/2026):** 229 fotos anotadas, crescendo com os envios do público.

> **In English.** CLaP-R is an open dataset of urban tree photos from São Paulo,
> Brazil, annotated with bounding boxes for four signs (cavity, pavement uplift,
> pruning, exposed root), plus the code to train a YOLO detector on it. Code under
> MIT, images and labels under CC BY 4.0. Anyone can contribute photos through
> the [portal](https://aqthurn.github.io/treerisk-ml/?lang=en).

O detector é uma ferramenta de pesquisa: não substitui a avaliação de um
profissional habilitado.

## Classes

| índice | classe | o que marca |
|---|---|---|
| 0 | `cavidade` | oco ou abertura no tronco ou nos galhos |
| 1 | `levantamento_pavimento` | calçada erguida ou quebrada pelas raízes |
| 2 | `poda` | marca de corte de galho |
| 3 | `raiz_exposta` | raiz grossa acima do solo |

As anotações estão no formato YOLO: um `.txt` por foto, com uma linha por caixa
(`classe x_centro y_centro largura altura`, valores de 0 a 1).

## O que tem aqui

| pasta | conteúdo |
|---|---|
| `dataset/` | fotos (`images/`) e anotações (`labels/`) |
| `mapeamento.csv` | origem de cada foto e o nome que ela recebeu no dataset |
| `scripts/` | preparação dos dados, treino, avaliação e importação dos envios |
| `notebooks/` | treino no Google Colab |
| `portal/` | site de envio de fotos (GitHub Pages + Supabase) |

Como rodar o treino, adicionar fotos e administrar o portal: [manual de uso](docs/MANUAL.md).

## Equipe

Arthur Nascimento Nabas de Oliveira, Bruno Galvani Thezolin, Brunno Nepomuceno,
Danilo Maranha, Gustavo Milano de Souza, Igor de Souza Bueno, Mariana Lopes
Francisco e Sidny de Almeida Molina Pereira.

## Licenças

| o quê | licença |
|---|---|
| Código (`scripts/`, `portal/`, `notebooks/`, `supabase/`, `config.py`) | [MIT](LICENSE) |
| Fotos e anotações (`dataset/`, `mapeamento.csv`) | [CC BY 4.0](LICENSE-DATASET) |
| Fonte Barlow (`portal/fonts/`) | SIL Open Font License ([OFL-Barlow.txt](portal/fonts/OFL-Barlow.txt)) |

Para usar o dataset, cite a fonte, por exemplo: *CLaP-R Dataset, Universidade
Paulista (UNIP) e Universidade São Judas Tadeu (USJT), 2026,
https://github.com/aqthurn/treerisk-ml*.

**Origem das fotos.** Todas as fotos foram tiradas pela equipe ou enviadas pelo
portal, por quem as tirou, sob a licença CC BY 4.0. Fotos baixadas da internet não
entram no dataset, porque a licença delas é dos autores. Em dez/2026, 36 fotos
nessa situação foram retiradas (marcadas como `REMOVIDA` no `mapeamento.csv`).

**Metadados.** As fotos mantêm o EXIF original, inclusive a localização GPS e o
modelo do aparelho. Quem envia pelo portal autoriza isso de forma explícita.

**Ultralytics.** O treino usa a biblioteca Ultralytics YOLO, que é AGPL-3.0. Os
modelos treinados com ela seguem os termos da Ultralytics, e não a licença MIT
deste código.
