import {
  CatalogCourse,
  CatalogProgram,
} from '../courseCatalog/courseCatalog.import';

const MAX_PASSAGE_LENGTH = 200;
const LIST_MARKER = /^(?:[-–•*]\s*|\d+(?:\.\d+)*[.)]\s*)+/;

/** Um pedaço literal da ementa ou do conteúdo, que o modelo cita pelo número. */
export interface Passage {
  id: number;
  courseKey: string;
  text: string;
}

interface CourseText {
  label: 'Ementa' | 'Conteúdo';
  /** Vazio quando o texto é o mesmo em todos os cursos. */
  programs: string[];
  text: string;
}

export function courseTexts(course: CatalogCourse): CourseText[] {
  const syllabuses = course.syllabusVariants ?? [
    { programs: [], syllabus: course.syllabus },
  ];
  const contents = course.contentVariants ?? [
    { programs: [], content: course.content },
  ];
  return [
    ...syllabuses.map(({ programs, syllabus }) => ({
      label: 'Ementa' as const,
      programs,
      text: syllabus ?? '',
    })),
    ...contents.map(({ programs, content }) => ({
      label: 'Conteúdo' as const,
      programs,
      text: content ?? '',
    })),
  ].filter(({ text }) => text);
}

/** Texto das candidatas para o prompt, com cada trecho numerado. */
export function numberPassages(courses: CatalogCourse[]) {
  const passages = new Map<number, Passage>();
  const blocks = courses.map((course) => {
    const texts = courseTexts(course).map(({ label, programs, text }) => {
      const lines = splitPassages(text).map((passage) => {
        const id = passages.size + 1;
        passages.set(id, { id, courseKey: course.key, text: passage });
        return `[${id}] ${passage}`;
      });
      const only = programs.length ? ` (${programs.join(', ')})` : '';
      return `${label}${only}:\n${lines.join('\n')}`;
    });
    return [
      `<cadeira key="${course.key}">`,
      `${course.name}, ${course.workloadHours} horas, ${describePrograms(course)}`,
      ...texts,
      '</cadeira>',
    ].join('\n');
  });
  return { passages, prompt: blocks.join('\n\n') };
}

export function describePrograms({ programs }: CatalogCourse): string {
  return programs
    .map(({ program, period }: CatalogProgram) => `${program}${period ?? '-'}`)
    .join(' ');
}

/** Divide por linha e por frase; o que ainda fica longo, nas vírgulas. */
export function splitPassages(text: string): string[] {
  return text
    .split(/\n+|(?<=[.;])\s+/)
    .flatMap(splitLong)
    .map((passage) =>
      passage.replace(/\s+/g, ' ').trim().replace(LIST_MARKER, ''),
    )
    .filter((passage) => /\p{L}{3}/u.test(passage));
}

function splitLong(passage: string): string[] {
  if (passage.length <= MAX_PASSAGE_LENGTH) return [passage];
  const parts: string[] = [''];
  for (const piece of passage.split(/(?<=,)\s+/)) {
    const joined = `${parts.at(-1)} ${piece}`.trim();
    if (joined.length <= MAX_PASSAGE_LENGTH) parts[parts.length - 1] = joined;
    else parts.push(piece);
  }
  return parts;
}
