'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { detectarImagem, enviarFoto } = require('../lib/imagem');

const pad = (b, n = 16) => Buffer.concat([Buffer.from(b), Buffer.alloc(Math.max(0, n - b.length))]);
const JPEG = pad([0xff, 0xd8, 0xff, 0xe0]);
const PNG = pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WEBP = Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'latin1');

test('imagens reais por magic bytes', () => {
  assert.equal(detectarImagem(JPEG, 1000), 'image/jpeg');
  assert.equal(detectarImagem(PNG, 1000), 'image/png');
  assert.equal(detectarImagem(WEBP, 1000), 'image/webp');
});

test('PDF, GIF, MP4 e texto com extensão .jpg são recusados', () => {
  assert.equal(detectarImagem(pad(Buffer.from('%PDF-1.7')), 1000), null);
  assert.equal(detectarImagem(pad(Buffer.from('GIF89a')), 1000), null);
  assert.equal(detectarImagem(pad(Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32])), 1000), null);
  assert.equal(detectarImagem(Buffer.from('isto.jpg é só texto longo'), 1000), null);
});

test('acima de maxBytes e entradas inválidas → null', () => {
  assert.equal(detectarImagem(pad(PNG, 100), 100), 'image/png');
  assert.equal(detectarImagem(pad(PNG, 101), 100), null);
  assert.equal(detectarImagem(undefined, 100), null);
});

test('enviarFoto grava nosniff e cache privado; mime inválido = 404', () => {
  const r = { h: null, s: null, b: null, set(h) { this.h = h; return this; }, status(s) { this.s = s; return this; }, send(b) { this.b = b; return this; }, json(b) { this.b = b; return this; } };
  enviarFoto(r, { buffer: JPEG, mime: 'image/jpeg', maxAgeSegundos: 60 });
  assert.equal(r.s, 200);
  assert.equal(r.h['X-Content-Type-Options'], 'nosniff');
  assert.equal(r.h['Cache-Control'], 'private, max-age=60');
  const r2 = Object.assign({}, r, { s: null });
  enviarFoto(r2, { buffer: JPEG, mime: 'image/svg+xml' });
  assert.equal(r2.s, 404);
});
