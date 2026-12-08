/* Colar no console da pagina do Chat Externo (entrada e= ou conversa h=). Sem rede, sem escrita. */
(() => {
  const V = 'v4', AZUL = 'rgb(44, 103, 234)', CREME = 'rgb(249, 242, 232)', BRANCO = 'rgb(255, 255, 255)', TINTA = 'rgb(15, 24, 73)';
  const st = document.getElementById('custom-css-chat');
  // marcador: o comentario (se o CMV o preservar) OU a assinatura v4 (regra do fundo da conversa com background-image none)
  const txt = st ? st.textContent : '';
  const temMarca = txt.includes('movee-chat-externo ' + V) || /custom-css-chat-messages[^{]*\{[^}]*background-image:\s*none/.test(txt);
  if (!st || !temMarca) {
    console.log(`FALHA GERAL: <style id="custom-css-chat"> ${st ? 'sem' : 'ausente, sem'} o marcador movee-chat-externo ${V} (CSS nosso nao esta carregado; resultado seria oco).`);
    return 'ABORTADO';
  }
  const emConversa = !!document.querySelector('.custom-css-chat-app[data-canal-estado]');
  const A = '.custom-css-chat-';
  // [pagina, seletor, propriedade, esperado]
  const alvos = [
    ['h', A + 'messages', 'background-color', CREME], ['h', A + 'messages', 'background-image', 'none'],
    ['h', A + 'conversation', 'background-color', CREME],
    ['h', A + 'canal-nova-conversa', 'display', 'none'],
    ['h', A + 'mic', 'background-color', AZUL],
    ['h', A + 'send', 'background-color', AZUL],
    ['h', A + 'avatar', 'background-color', AZUL],
    ['h', A + 'sidebar-avatar', 'background-color', AZUL],
    ['h', A + 'list-avatar', 'background-color', AZUL],
    ['h', A + 'sidebar-header', 'background-color', BRANCO],
    ['h', A + 'header', 'color', TINTA],
    ['h', A + 'composer', 'background-color', BRANCO],
    ['h', A + 'input-wrap', 'background-color', CREME],
    ['e', A + 'entrada', 'background-color', BRANCO],
    ['e', A + 'entrada-enviar', 'background-color', AZUL],
    ['e', A + 'entrada-continuar', 'background-color', AZUL],
    ['e', A + 'entrada-continuar', 'color', BRANCO],
    ['e', A + 'entrada-comecar-nova', 'color', AZUL],
    ['e', A + 'entrada-comecar-nova', 'background-color', 'rgba(0, 0, 0, 0)'],
    ['e', A + 'screen:has(' + A + 'entrada)', 'background-color', CREME],
  ];
  let ok = 0, falha = 0, ausente = 0;
  for (const [pg, sel, prop, esp] of alvos) {
    const els = document.querySelectorAll(sel);
    const rot = `[${pg}] ${sel} ${prop}`;
    if (!els.length) { ausente++; console.log(`AUSENTE  ${rot} (alvo ausente nesta pagina)`); continue; }
    if (pg === 'h' && !emConversa) { ausente++; console.log(`AUSENTE  ${rot} (pagina sem data-canal-estado)`); continue; }
    const bad = [...els].map(e => getComputedStyle(e)[prop]).filter(v => v !== esp);
    if (bad.length) { falha++; console.log(`FALHA    ${rot}: esperado ${esp}, obtido ${bad[0]}`); } else { ok++; console.log(`OK       ${rot}`); }
  }
  const r = `${ok} OK / ${falha} FALHA / ${ausente} ausente(s)`;
  console.log('TOTAL ' + r);
  return r;
})();
