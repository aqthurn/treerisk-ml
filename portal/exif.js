// CLaP-R — leitura dos metadados EXIF de um JPEG (aparelho, data, GPS, camera).
// Usado pela pagina de administracao. So le: nao altera a foto.
'use strict';

(() => {
  // Tamanho em bytes de cada tipo TIFF
  const TAM = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

  // Bloco TIFF do segmento APP1 "Exif", ou null se o JPEG nao tiver EXIF.
  function blocoExif(bytes) {
    if (bytes[0] !== 0xFF || bytes[1] !== 0xD8) return null;
    let i = 2;
    while (i + 4 <= bytes.length && bytes[i] === 0xFF) {
      const tipo = bytes[i + 1];
      if (tipo === 0xFF) { i++; continue; }
      if (tipo === 0xDA || tipo === 0xD9) break;
      if (tipo === 0x01 || (tipo >= 0xD0 && tipo <= 0xD7)) { i += 2; continue; }
      const tam = (bytes[i + 2] << 8) | bytes[i + 3];
      if (tam < 2) break;
      const fim = Math.min(i + 2 + tam, bytes.length);   // leitura parcial: usa o que chegou
      if (tipo === 0xE1 && fim - i > 10 && String.fromCharCode(...bytes.subarray(i + 4, i + 10)) === 'Exif\0\0') {
        return bytes.subarray(i + 10, fim);
      }
      i += 2 + tam;
    }
    return null;
  }

  function lerIfd(v, le, pos) {
    const tags = {};
    if (pos < 8 || pos + 2 > v.byteLength) return tags;
    const n = v.getUint16(pos, le);
    for (let k = 0; k < n; k++) {
      const e = pos + 2 + 12 * k;
      if (e + 12 > v.byteLength) break;
      const tag = v.getUint16(e, le), tipo = v.getUint16(e + 2, le), qtd = v.getUint32(e + 4, le);
      const tam = (TAM[tipo] || 0) * qtd;
      if (!tam) continue;
      const ini = tam > 4 ? v.getUint32(e + 8, le) : e + 8;
      if (ini + tam > v.byteLength) continue;
      tags[tag] = valor(v, le, tipo, qtd, ini);
    }
    return tags;
  }

  function valor(v, le, tipo, qtd, ini) {
    if (tipo === 2) {   // texto ASCII terminado em zero
      let s = '';
      for (let k = 0; k < qtd; k++) { const c = v.getUint8(ini + k); if (!c) break; s += String.fromCharCode(c); }
      return s.trim();
    }
    const lista = [];
    for (let k = 0; k < Math.min(qtd, 16); k++) {
      const p = ini + k * TAM[tipo];
      switch (tipo) {
        case 1: case 7: lista.push(v.getUint8(p)); break;
        case 6: lista.push(v.getInt8(p)); break;
        case 3: lista.push(v.getUint16(p, le)); break;
        case 8: lista.push(v.getInt16(p, le)); break;
        case 4: lista.push(v.getUint32(p, le)); break;
        case 9: lista.push(v.getInt32(p, le)); break;
        case 5: { const d = v.getUint32(p + 4, le); lista.push(d ? v.getUint32(p, le) / d : NaN); break; }
        case 10: { const d = v.getInt32(p + 4, le); lista.push(d ? v.getInt32(p, le) / d : NaN); break; }
        case 11: lista.push(v.getFloat32(p, le)); break;
        case 12: lista.push(v.getFloat64(p, le)); break;
      }
    }
    return qtd === 1 ? lista[0] : lista;
  }

  const grausDecimais = (g, ref) => {
    if (!Array.isArray(g) || g.length < 3 || g.some((x) => !Number.isFinite(x))) return null;
    const d = g[0] + g[1] / 60 + g[2] / 3600;
    return ref === 'S' || ref === 'W' ? -d : d;
  };
  const numero = (x) => (Number.isFinite(x) ? x : null);

  // "2026:12:10 14:33:02" -> Date (horario local do aparelho)
  function data(texto) {
    const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d)(?::(\d\d))?/.exec(texto || '');
    return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) : null;
  }

  /** Metadados de um JPEG (Uint8Array). Devolve null se nao houver EXIF. */
  function lerExif(bytes) {
    const tiff = blocoExif(bytes);
    if (!tiff || tiff.length < 8) return null;
    const v = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
    const ordem = v.getUint16(0);
    if (ordem !== 0x4949 && ordem !== 0x4D4D) return null;
    const le = ordem === 0x4949;
    const ifd0 = lerIfd(v, le, v.getUint32(4, le));
    const exif = typeof ifd0[0x8769] === 'number' ? lerIfd(v, le, ifd0[0x8769]) : {};
    const gps = typeof ifd0[0x8825] === 'number' ? lerIfd(v, le, ifd0[0x8825]) : {};

    const lat = grausDecimais(gps[2], gps[1]);
    const lon = grausDecimais(gps[4], gps[3]);
    const alt = numero(gps[6]);
    return {
      fabricante: ifd0[0x010F] || '',
      modelo: ifd0[0x0110] || '',
      software: ifd0[0x0131] || '',
      tiradaEm: data(exif[0x9003] || exif[0x9004] || ifd0[0x0132]),
      fuso: exif[0x9011] || '',
      exposicao: numero(exif[0x829A]),
      abertura: numero(exif[0x829D]),
      iso: numero(Array.isArray(exif[0x8827]) ? exif[0x8827][0] : exif[0x8827]),
      focal: numero(exif[0x920A]),
      lente: exif[0xA434] || '',
      gps: lat !== null && lon !== null && !(lat === 0 && lon === 0) ? {
        lat, lon,
        altitude: alt === null ? null : (gps[5] === 1 ? -alt : alt),
        direcao: numero(gps[0x11]),
        precisao: numero(gps[0x1F]),
      } : null,
    };
  }

  // Nome do aparelho sem repetir a marca ("Apple" + "iPhone 13" ou "samsung" + "SM-A525M").
  function aparelho(m) {
    if (!m) return '';
    const marca = m.fabricante.trim(), modelo = m.modelo.trim();
    if (!modelo) return marca;
    return marca && !modelo.toLowerCase().startsWith(marca.toLowerCase()) ? `${marca} ${modelo}` : modelo;
  }

  window.EXIF = { lerExif, aparelho };
})();
