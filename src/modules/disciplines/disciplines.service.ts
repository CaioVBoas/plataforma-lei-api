import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, SituacaoCadastro } from '@prisma/client';
import {
  toCourseLevel,
  toNivelCurso,
} from '../../common/mappers/courseLevel.mapper';
import { withActiveAccount } from '../../common/utils/activeAccount';
import { DELETED_EMAIL_DOMAIN } from '../../common/utils/deletedAccount';
import { parseUserId } from '../../common/utils/parseUserId';
import { PrismaService } from '../../database/prisma.service';
import { MatchQueue } from '../matchmaking/matchQueue.service';
import { lockCourses, lockMatchRequests } from '../projects/projects.locks';
import { COUNTING_PROJECT, taughtBy } from '../projects/projects.rules';
import { CoTeacherDto, DisciplineDto } from './dto/discipline.dto';
import { CreateDisciplineDto } from './dto/createDiscipline.dto';
import { UpdateDisciplineDto } from './dto/updateDiscipline.dto';

const UFPE_EMAIL = /@(cin\.)?ufpe\.br$/i;

const COURSE_SELECT = {
  id: true,
  professorId: true,
  name: true,
  code: true,
  semester: true,
  expectedLevel: true,
  enrolledStudents: true,
  teamSize: true,
  calendar: { select: { isCurrent: true } },
  skills: { select: { skill: { select: { name: true } } } },
  coTeachers: {
    select: {
      professor: { select: { name: true, user: { select: { email: true } } } },
    },
  },
  _count: { select: { projects: { where: COUNTING_PROJECT } } },
} satisfies Prisma.CourseSelect;

type CourseRow = Prisma.CourseGetPayload<{ select: typeof COURSE_SELECT }>;

const normalizeEmail = (email: string) => email.trim().toLowerCase();

/** O que o match lê da turma e este módulo muda. */
const matchedFields = ({ name, expectedLevel, skills }: CourseRow) =>
  JSON.stringify([
    name,
    expectedLevel,
    skills.map(({ skill }) => skill.name).sort(),
  ]);

@Injectable()
export class DisciplinesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly matchQueue: MatchQueue,
  ) {}

  async list(userId: string): Promise<DisciplineDto[]> {
    const professorId = await this.professorIdOf(userId);
    const courses = await this.prisma.course.findMany({
      where: taughtBy(professorId),
      select: COURSE_SELECT,
      orderBy: [{ semester: 'desc' }, { name: 'asc' }],
    });
    return courses.map((course) => this.toDto(course));
  }

  async get(userId: string, id: number): Promise<DisciplineDto> {
    const professorId = await this.professorIdOf(userId);
    return this.toDto(await this.findAccessible(id, professorId));
  }

  async create(
    userId: string,
    dto: CreateDisciplineDto,
  ): Promise<DisciplineDto> {
    const professorId = await this.professorIdOf(userId);
    this.assertTeamFits(dto.teamSize, dto.students);

    const calendar = await this.prisma.academicCalendar.findFirst({
      where: { isCurrent: true },
      select: { semester: true },
    });
    if (!calendar) {
      throw new ConflictException(
        'Não há semestre letivo corrente configurado.',
      );
    }

    const skillNames = this.uniqueSkills(dto.skills);

    try {
      const created = await withActiveAccount(
        this.prisma,
        parseUserId(userId),
        async (tx) => {
          const skillIds = await this.upsertSkills(tx, skillNames);
          const course = await tx.course.create({
            data: {
              professorId,
              name: dto.name,
              code: dto.code,
              semester: calendar.semester,
              expectedLevel: toNivelCurso(dto.level),
              enrolledStudents: dto.students,
              teamSize: dto.teamSize,
              skills: { create: skillIds.map((skillId) => ({ skillId })) },
            },
            select: COURSE_SELECT,
          });
          await this.matchQueue.courseChanged(tx, course.id);
          return course;
        },
      );
      this.matchQueue.wake();
      return this.toDto(created);
    } catch (error) {
      this.rethrowDuplicateCode(error);
      throw error;
    }
  }

  async update(
    userId: string,
    id: number,
    dto: UpdateDisciplineDto,
  ): Promise<DisciplineDto> {
    const professorId = await this.professorIdOf(userId);
    const current = await this.findAccessible(id, professorId);

    // Valida o resultado da atualização, não só o que veio no corpo: mudar
    // apenas `students` também pode deixar a equipe maior que a turma.
    const students = dto.students ?? current.enrolledStudents;
    const teamSize = dto.teamSize ?? current.teamSize;
    this.assertTeamFits(teamSize, students);

    const skillNames = dto.skills ? this.uniqueSkills(dto.skills) : undefined;

    try {
      const updated = await withActiveAccount(
        this.prisma,
        parseUserId(userId),
        async (tx) => {
          // Trava antes de comparar: o match grava com a mesma linha travada
          await lockCourses(tx, [id]);
          const before = await tx.course.findUniqueOrThrow({
            where: { id },
            select: COURSE_SELECT,
          });
          if (skillNames) {
            const skillIds = await this.upsertSkills(tx, skillNames);
            await tx.courseSkill.deleteMany({ where: { courseId: id } });
            await tx.courseSkill.createMany({
              data: skillIds.map((skillId) => ({ courseId: id, skillId })),
            });
          }
          const course = await tx.course.update({
            where: { id },
            data: {
              name: dto.name,
              code: dto.code,
              expectedLevel: dto.level ? toNivelCurso(dto.level) : undefined,
              enrolledStudents: dto.students,
              teamSize: dto.teamSize,
            },
            select: COURSE_SELECT,
          });
          if (matchedFields(course) !== matchedFields(before)) {
            await this.matchQueue.courseChanged(tx, id);
          }
          return course;
        },
      );
      this.matchQueue.wake();
      return this.toDto(updated);
    } catch (error) {
      this.rethrowDuplicateCode(error);
      throw error;
    }
  }

  async remove(userId: string, id: number): Promise<void> {
    const professorId = await this.professorIdOf(userId);
    const current = await this.findAccessible(id, professorId);
    if (current.professorId !== professorId) {
      throw new ConflictException(
        'Apenas o docente responsável pode excluir a turma.',
      );
    }

    await withActiveAccount(this.prisma, parseUserId(userId), async (tx) => {
      // Uma proposta pode estar chegando agora.
      await lockCourses(tx, [id]);
      // Conta tudo, até proposta recusada e projeto encerrado: são o histórico.
      const projects = await tx.project.count({ where: { courseId: id } });
      if (projects > 0) {
        throw new ConflictException(
          'Esta turma tem propostas ou projetos. Ela fica guardada com o histórico deles.',
        );
      }
      const teachers = await tx.courseProfessor.findMany({
        where: { courseId: id },
        select: { professorId: true },
      });
      // Antes da exclusão, que apaga os matches em cascata
      await lockMatchRequests(tx);
      await tx.course.delete({ where: { id } });
      await this.matchQueue.teachersLeft(tx, [
        professorId,
        ...teachers.map((teacher) => teacher.professorId),
      ]);
    });
  }

  async inviteCoTeacher(
    userId: string,
    id: number,
    rawEmail: string,
  ): Promise<DisciplineDto> {
    const professorId = await this.professorIdOf(userId);
    const course = await this.findAccessible(id, professorId);

    const email = normalizeEmail(rawEmail);
    if (!UFPE_EMAIL.test(email)) {
      throw new BadRequestException(
        'Use o e-mail @ufpe.br ou @cin.ufpe.br do colega.',
      );
    }

    if (!course.calendar?.isCurrent) {
      const current = await this.prisma.academicCalendar.findFirst({
        where: { isCurrent: true },
        select: { semester: true },
      });
      throw new ConflictException(
        `Só turmas de ${current?.semester ?? 'o semestre corrente'} aceitam convite.`,
      );
    }

    // Sem modelo de convite pendente no schema: só entra quem já é docente.
    // Quem não foi aprovado é tratado como quem não tem conta: a resposta não
    // revela a situação do cadastro.
    const colleague = await this.prisma.professor.findFirst({
      where: { user: { email }, signupStatus: SituacaoCadastro.APROVADO },
      select: { id: true, userId: true },
    });
    if (!colleague) {
      throw new NotFoundException(
        'Nenhum docente cadastrado com este e-mail. Peça ao colega que crie a conta na plataforma antes de convidá-lo.',
      );
    }

    if (colleague.id === professorId) {
      throw new ConflictException('Você já é docente desta turma.');
    }
    const alreadyIn =
      colleague.id === course.professorId ||
      (await this.prisma.courseProfessor.count({
        where: { courseId: id, professorId: colleague.id },
      })) > 0;
    if (alreadyIn) {
      throw new ConflictException('Este colega já está na turma.');
    }

    try {
      await withActiveAccount(this.prisma, colleague.userId, async (tx) => {
        await tx.courseProfessor.create({
          data: { courseId: id, professorId: colleague.id },
        });
        await this.matchQueue.teacherJoined(tx, id, colleague.id);
      });
      this.matchQueue.wake();
    } catch (error) {
      // Dois convites simultâneos para o mesmo colega.
      if (this.isUniqueViolation(error)) {
        throw new ConflictException('Este colega já está na turma.');
      }
      throw error;
    }
    return this.toDto(await this.findById(id));
  }

  async removeCoTeacher(
    userId: string,
    id: number,
    rawEmail: string,
  ): Promise<DisciplineDto> {
    const professorId = await this.professorIdOf(userId);
    await this.findAccessible(id, professorId);

    const email = normalizeEmail(rawEmail);
    await this.prisma.$transaction(async (tx) => {
      // Dois co-docentes saindo juntos, ou o responsável excluindo a conta
      // agora: sem a trava, cada um veria o outro ainda na turma.
      await lockCourses(tx, [id]);
      const removed = await tx.professor.findFirst({
        where: { user: { email } },
        select: { id: true },
      });
      const { count } = await tx.courseProfessor.deleteMany({
        where: {
          courseId: id,
          professor: { user: { email } },
        },
      });
      if (count === 0) {
        throw new NotFoundException('Este colega não está na turma.');
      }
      const leftWithoutTeacher = await tx.course.count({
        where: {
          id,
          coTeachers: { none: {} },
          professor: { user: { email: { endsWith: DELETED_EMAIL_DOMAIN } } },
        },
      });
      if (leftWithoutTeacher > 0) {
        throw new ConflictException(
          'O docente responsável saiu da plataforma e este é o último da turma. Convide outro docente antes de removê-lo.',
        );
      }
      await this.matchQueue.teachersLeft(tx, [removed!.id]);
    });

    // Quem se removeu perde o acesso, então a releitura não filtra por docente.
    return this.toDto(await this.findById(id));
  }

  /** O docente vem sempre do `sub` do token, nunca de parâmetro do cliente. */
  private async professorIdOf(userId: string): Promise<number> {
    const id = Number(userId);
    if (!Number.isInteger(id)) {
      throw new NotFoundException('Docente não encontrado.');
    }
    const professor = await this.prisma.professor.findUnique({
      where: { userId: id },
      select: { id: true },
    });
    if (!professor) {
      throw new NotFoundException('Docente não encontrado.');
    }
    return professor.id;
  }

  // 404 e não 403: não revela a existência de disciplinas de terceiros.
  private async findAccessible(
    id: number,
    professorId: number,
  ): Promise<CourseRow> {
    const course = await this.prisma.course.findFirst({
      where: { id, ...taughtBy(professorId) },
      select: COURSE_SELECT,
    });
    if (!course) {
      throw new NotFoundException('Turma não encontrada.');
    }
    return course;
  }

  private async findById(id: number): Promise<CourseRow> {
    const course = await this.prisma.course.findUnique({
      where: { id },
      select: COURSE_SELECT,
    });
    if (!course) {
      throw new NotFoundException('Turma não encontrada.');
    }
    return course;
  }

  private assertTeamFits(teamSize: number, students: number) {
    if (teamSize > students) {
      throw new BadRequestException(
        'O tamanho da equipe precisa caber na turma.',
      );
    }
  }

  private uniqueSkills(names: string[]): string[] {
    const unique = [...new Set(names.map((name) => name.trim()))].filter(
      Boolean,
    );
    if (unique.length === 0) {
      throw new BadRequestException('Informe ao menos uma competência.');
    }
    return unique;
  }

  // O catálogo cresce com o uso: nome desconhecido vira competência nova. Em
  // ordem alfabética, para duas turmas salvas juntas não se travarem.
  private async upsertSkills(
    tx: Prisma.TransactionClient,
    names: string[],
  ): Promise<number[]> {
    const skills = await Promise.all(
      [...names].sort().map((name) =>
        tx.skill.upsert({
          where: { name },
          update: {},
          create: { name },
          select: { id: true },
        }),
      ),
    );
    return skills.map((skill) => skill.id);
  }

  private isUniqueViolation(error: unknown): boolean {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    );
  }

  private rethrowDuplicateCode(error: unknown) {
    if (this.isUniqueViolation(error)) {
      throw new ConflictException(
        'Você já tem uma turma com este código neste semestre.',
      );
    }
  }

  private toDto(course: CourseRow): DisciplineDto {
    // O Prisma lê cada relação numa consulta: o colega apagado entre duas delas
    // chega nulo, apesar do tipo, e já não é da turma.
    const coTeachers: CoTeacherDto[] = course.coTeachers
      .filter(({ professor }) => professor?.user)
      .map(({ professor }) => ({
        email: professor.user.email,
        name: professor.name,
      }));
    return {
      id: String(course.id),
      name: course.name,
      code: course.code,
      semester: course.semester,
      level: toCourseLevel(course.expectedLevel),
      students: course.enrolledStudents,
      teamSize: course.teamSize,
      skills: course.skills.map(({ skill }) => skill.name),
      coTeachers,
      activeProjects: course._count.projects,
      isCurrent: course.calendar?.isCurrent ?? false,
    };
  }
}
