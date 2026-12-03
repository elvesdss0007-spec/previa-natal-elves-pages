// Catálogo inteiramente sintético, exclusivo da prévia do painel.
// Não contém nomes de convidados, escolhas, perfis ou outros dados reais.
const source = {
  "Comida": ["Alimento de teste 01", "Alimento de teste 02"],
  "Bebidas": ["Bebida de teste 01"],
  "Sobremesas": ["Sobremesa de teste 01"],
  "Frutas": ["Fruta de teste 01"],
  "Produtos de Limpeza": ["Produto de limpeza de teste 01"],
  "Descartáveis": ["Descartável de teste 01"],
  "Café da manhã": ["Item de café da manhã de teste 01"]
};
export const categories = Object.freeze(
  Object.fromEntries(Object.entries(source).map(([name, labels]) => [name, Object.freeze(labels)]))
);
