/**
 * Competências que a triagem pode dar a uma demanda. O site combina demanda e
 * turma pelo nome, então ela só usa nomes desta lista. A tabela `Skill` não
 * serve de fonte: organizações e docentes também criam nomes nela.
 */
export const SKILL_VOCABULARY = [
  'Algoritmos e otimização',
  'Aprendizado de máquina',
  'Arquitetura de software',
  'Banco de dados',
  'Ciência de dados',
  'Computação em nuvem',
  'Computação gráfica',
  'Desenvolvimento móvel',
  'Desenvolvimento web',
  'Engenharia de software',
  'Georreferenciamento',
  'Gestão de projetos',
  'Integração de sistemas',
  'Inteligência artificial',
  'Interação humano computador',
  'Internet das coisas',
  'Jogos digitais',
  'Levantamento de requisitos',
  'LGPD e privacidade',
  'Modelagem de processos',
  'Processamento de áudio e voz',
  'Processamento de linguagem natural',
  'Recuperação de informação',
  'Redes de computadores',
  'Robótica',
  'Segurança da informação',
  'Sincronização offline',
  'Sistemas de apoio à decisão',
  'Sistemas distribuídos',
  'Sistemas embarcados',
  'Testes de software',
  'Visão computacional',
  'Visualização de dados',
] as const;

export type VocabularySkill = (typeof SKILL_VOCABULARY)[number];
