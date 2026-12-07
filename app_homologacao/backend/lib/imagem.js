'use strict';
// Detecção de imagem por magic bytes e resposta de foto com headers fixos.
// Extraído de campanha-dto.js (chat-motorista, tarefa 1.2) — reusado pelo chat.

const MIMES_IMAGEM = ['image/jpeg', 'image/png', 'image/webp'];

/** Mime real pelos bytes iniciais; `null` se não for JPEG/PNG/WebP (SVG e demais recusados) ou acima de `maxBytes`. */
function detectarImagem(buf, maxBytes) {
  if (!Buffer.isBuffer(buf) || buf.length < 12 || buf.length > maxBytes) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** Responde a imagem com nosniff + cache privado; mime fora da lista ou sem buffer = 404. */
function enviarFoto(res, { buffer, mime, maxAgeSegundos = 300 } = {}) {
  if (!buffer || !MIMES_IMAGEM.includes(mime)) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
  res.set({
    'Content-Type': mime,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': `private, max-age=${maxAgeSegundos}`,
  });
  return res.status(200).send(buffer);
}

module.exports = { detectarImagem, enviarFoto, MIMES_IMAGEM };
