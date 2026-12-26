// Ejemplo para ver cómo queda un mapa antes de tener clases propias. No se guarda ni se mezcla con tus datos.
const ES = {
  Biología: {
    'Obtener energía': [
      ['Respiración celular', 'Proceso en el que la célula rompe la glucosa para obtener energía.'],
      ['Mitocondria', 'Parte de la célula donde ocurre casi toda la respiración.'],
      ['Glucólisis', 'Primera etapa: parte la glucosa en dos moléculas de piruvato.'],
      ['Ciclo de Krebs', 'Serie de reacciones que termina de romper el piruvato y libera dióxido de carbono.'],
      ['ATP', 'Molécula que guarda y entrega energía dentro de la célula.'],
    ],
    'Capturar la luz': [
      ['Fotosíntesis', 'Proceso en el que las plantas usan luz para fabricar glucosa.'],
      ['Cloroplasto', 'Parte de la célula vegetal donde ocurre la fotosíntesis.'],
      ['Clorofila', 'Pigmento verde que absorbe la luz.'],
      ['Ciclo de Calvin', 'Etapa que usa dióxido de carbono para construir azúcares.'],
    ],
    'Moléculas que circulan': [
      ['Glucosa', 'Azúcar simple que sirve de combustible a la célula.'],
      ['Oxígeno', 'Gas que libera la fotosíntesis y que consume la respiración.'],
      ['Dióxido de carbono', 'Gas que libera la respiración y que consume la fotosíntesis.'],
    ],
  },
  rels: [
    ['Respiración celular', 'produce', 'ATP'], ['Respiración celular', 'ocurre en', 'Mitocondria'], ['Glucólisis', 'es parte de', 'Respiración celular'],
    ['Ciclo de Krebs', 'es parte de', 'Respiración celular'], ['Ciclo de Krebs', 'depende de', 'Glucólisis'], ['Glucólisis', 'rompe', 'Glucosa'],
    ['Respiración celular', 'consume', 'Oxígeno'], ['Ciclo de Krebs', 'libera', 'Dióxido de carbono'], ['Fotosíntesis', 'fabrica', 'Glucosa'],
    ['Fotosíntesis', 'libera', 'Oxígeno'], ['Fotosíntesis', 'ocurre en', 'Cloroplasto'], ['Cloroplasto', 'contiene', 'Clorofila'],
    ['Fotosíntesis', 'depende de', 'Clorofila'], ['Ciclo de Calvin', 'es parte de', 'Fotosíntesis'], ['Ciclo de Calvin', 'usa', 'Dióxido de carbono'],
  ],
};
const EN = {
  Biology: {
    'Getting energy': [
      ['Cellular respiration', 'Process in which the cell breaks down glucose to get energy.'],
      ['Mitochondrion', 'Part of the cell where most of respiration takes place.'],
      ['Glycolysis', 'First stage: it splits glucose into two pyruvate molecules.'],
      ['Krebs cycle', 'Series of reactions that finishes breaking down pyruvate and releases carbon dioxide.'],
      ['ATP', 'Molecule that stores and delivers energy inside the cell.'],
    ],
    'Capturing light': [
      ['Photosynthesis', 'Process in which plants use light to make glucose.'],
      ['Chloroplast', 'Part of the plant cell where photosynthesis takes place.'],
      ['Chlorophyll', 'Green pigment that absorbs light.'],
      ['Calvin cycle', 'Stage that uses carbon dioxide to build sugars.'],
    ],
    'Molecules that circulate': [
      ['Glucose', 'Simple sugar the cell uses as fuel.'],
      ['Oxygen', 'Gas released by photosynthesis and used up by respiration.'],
      ['Carbon dioxide', 'Gas released by respiration and used up by photosynthesis.'],
    ],
  },
  rels: [
    ['Cellular respiration', 'produces', 'ATP'], ['Cellular respiration', 'happens in', 'Mitochondrion'], ['Glycolysis', 'is part of', 'Cellular respiration'],
    ['Krebs cycle', 'is part of', 'Cellular respiration'], ['Krebs cycle', 'depends on', 'Glycolysis'], ['Glycolysis', 'breaks down', 'Glucose'],
    ['Cellular respiration', 'uses up', 'Oxygen'], ['Krebs cycle', 'releases', 'Carbon dioxide'], ['Photosynthesis', 'makes', 'Glucose'],
    ['Photosynthesis', 'releases', 'Oxygen'], ['Photosynthesis', 'happens in', 'Chloroplast'], ['Chloroplast', 'contains', 'Chlorophyll'],
    ['Photosynthesis', 'depends on', 'Chlorophyll'], ['Calvin cycle', 'is part of', 'Photosynthesis'], ['Calvin cycle', 'uses', 'Carbon dioxide'],
  ],
};

export function demoGraph(lang) {
  const { rels, ...subjects } = lang === 'en' ? EN : ES, concepts = {};
  for (const [materia, temas] of Object.entries(subjects)) {
    for (const [tema, list] of Object.entries(temas)) for (const [name, def] of list) concepts[name] = { key: name, name, def, materia, tema, subtema: '', occ: [] };
  }
  return { concepts, rels: rels.map(([a, type, b]) => ({ a, b, type })) };
}
