// "Consultor" ou "Consultora" a partir do primeiro nome, para quem ainda não escolheu como assina.
// É só um palpite inicial: cada pessoa troca no Perfil, e o administrador troca em Equipe.

const sem = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

// Nomes femininos que não terminam em "a".
const FEM = new Set(`
raquel isabel mabel ester esther rute ruth beatriz ines inez lourdes mercedes carmen ingrid astrid miriam mirian miriam
yasmin yasmim jasmin jasmine jaqueline jacqueline michele michelle daniele danielle gabriele gabrielle rafaele rafaelle
simone alice beatrice denise elaine eliane cristiane christiane viviane liliane ariane tatiane rosane ivone yvone aline
caroline carolaine cleide neide lis liz rachel isis iris thais tais lais nicole gisele giselle adele noemi ellen helen
karen kellen evelyn evelin evellyn jennifer kimberly kimberlly ashley emily emilly suelen suellen marlene arlene darlene
irene helene elizabeth elisabete elisabeth isabelle isabele kelly kely sueli suely neli nely deise daise taise elis
agnes dolores socorro conceicao lurdes rosemary rosimeire rosimere rosemeire marcele marcelle raissa rayane raiane
dayane daiane jhenifer jenifer stefany stephanie stefanie tiffany ketlen kethlen ketelin kauane
`.split(/\s+/).filter(Boolean));

// Nomes masculinos que terminam em "a".
const MASC = new Set(`
luca lucca gianluca joshua josua nicola akira sasha misha mattia juda judah elisha ezra noah jonah
`.split(/\s+/).filter(Boolean));

/** 'Consultora' se o primeiro nome parece feminino; senão 'Consultor'. */
export function tituloPeloNome(nome) {
  const first = sem(nome).split(/[^a-z]+/).find(Boolean) || '';
  if (!first) return 'Consultor';
  if (MASC.has(first)) return 'Consultor';
  if (FEM.has(first)) return 'Consultora';
  if (first.endsWith('a')) return 'Consultora';
  if (/(iane|yane|aine|line|lene|elle|ele|ise|ice|ely|elly|ily|illy)$/.test(first)) return 'Consultora';
  return 'Consultor';
}
