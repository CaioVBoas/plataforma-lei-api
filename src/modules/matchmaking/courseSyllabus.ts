import { includesWords } from '../../common/utils/includesWords';
import { CatalogCourse } from '../courseCatalog/courseCatalog.import';
import { normalizeText } from '../triage/literalText';
import { courseTexts, splitPassages } from '../triage/passages';

/**
 * Trechos da ementa e do conteúdo da cadeira com o nome da turma. A turma não
 * diz de que curso é: quando o texto muda de um curso para outro, só vale o que
 * está em todos. Vazio quando não há cadeira com esse nome ou nada em comum.
 */
export function findSyllabus(
  catalog: CatalogCourse[],
  courseName: string,
): string[] {
  const wanted = normalizeText(courseName);
  const [first, ...others] = catalog
    .filter(({ name }) => normalizeText(name) === wanted)
    .flatMap(textsByProgram);
  if (!first) return [];
  return splitPassages(first).filter((passage) =>
    others.every((text) => includesWords(text, passage)),
  );
}

function textsByProgram(course: CatalogCourse): string[] {
  const texts = courseTexts(course);
  return course.programs.map(({ program }) =>
    texts
      .filter(({ programs }) => !programs.length || programs.includes(program))
      .map(({ text }) => text)
      .join('\n'),
  );
}
