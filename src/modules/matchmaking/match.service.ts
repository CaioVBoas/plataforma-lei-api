import { Injectable } from '@nestjs/common';
import { maskText } from '../../common/utils/maskText';
import { AiService } from '../ai/ai.service';
import { CourseCatalogService } from '../courseCatalog/courseCatalog.service';
import { findSyllabus } from './courseSyllabus';
import {
  MATCH_PROMPT,
  MATCH_PROMPT_VERSION,
  matchSchema,
} from './match.prompt';
import { MatchCourse, MatchDemand, MatchResult } from './match.types';
import { CandidateCourse, checkMatches } from './matchCheck';

@Injectable()
export class MatchService {
  constructor(
    private readonly ai: AiService,
    private readonly courseCatalog: CourseCatalogService,
  ) {}

  /**
   * Compara uma demanda com as turmas de um docente. Só avalia: não lê nem
   * grava nada delas. Falha da IA volta em `failure`, sem lançar erro.
   */
  async match(
    demand: MatchDemand,
    courses: MatchCourse[],
    caller: {
      professorId?: number;
      isStillWanted?: () => Promise<boolean>;
    } = {},
  ): Promise<MatchResult> {
    const catalog = await this.courseCatalog.list();
    const maskedDemand = maskDemand(demand);
    const described = courses.map((course) => ({
      ...maskCourse(course),
      syllabus: findSyllabus(catalog, course.name, course.courseKey),
    }));
    const candidates = described.filter(hasSomethingToCite);
    const withoutData = described
      .filter((course) => !hasSomethingToCite(course))
      .map(({ id }) => `turma ${id}: sem ementa e sem competências`);
    if (!candidates.length) {
      return {
        matches: [],
        discarded: withoutData,
        runId: null,
        failure: null,
      };
    }

    const result = await this.ai.run({
      kind: 'MATCH',
      demandId: demand.id,
      ...caller,
      prompt: { version: MATCH_PROMPT_VERSION, system: MATCH_PROMPT },
      input: toInput(maskedDemand, candidates),
      schema: matchSchema.superRefine((output, issues) => {
        const checked = checkMatches(output, maskedDemand, candidates);
        if (!checked.matches.length) {
          issues.addIssue({
            code: 'custom',
            message: checked.discarded.join('; '),
          });
        }
      }),
    });
    if (!result.ok) {
      const { reason, retryAfterMs } = result;
      return {
        matches: [],
        discarded: withoutData,
        runId: null,
        failure: { reason, retryAfterMs },
      };
    }

    const checked = checkMatches(result.data, maskedDemand, candidates);
    return {
      matches: checked.matches,
      discarded: [...withoutData, ...checked.discarded],
      runId: result.runId,
      failure: null,
    };
  }
}

function hasSomethingToCite({ skills, syllabus }: CandidateCourse): boolean {
  return skills.length > 0 || syllabus.length > 0;
}

function maskDemand(demand: MatchDemand): MatchDemand {
  return {
    ...demand,
    title: maskText(demand.title),
    problem: maskText(demand.problem),
    description: maskText(demand.description),
    skills: demand.skills.map((skill) => maskText(skill)),
  };
}

function maskCourse(course: MatchCourse): MatchCourse {
  return {
    ...course,
    name: maskText(course.name),
    description: course.description && maskText(course.description),
    skills: course.skills.map((skill) => maskText(skill)),
  };
}

/** O nível fica de fora: a regra dele é aplicada em `checkMatches`. */
function toInput(
  { title, problem, description, skills }: MatchDemand,
  courses: CandidateCourse[],
) {
  return {
    demand: { title, problem, description, skills },
    courses: courses.map((course, index) => ({
      number: index + 1,
      name: course.name,
      skills: course.skills,
      description: course.description,
      syllabus: course.syllabus,
    })),
  };
}
