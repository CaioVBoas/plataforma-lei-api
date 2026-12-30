import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  EstagioProjeto,
  ParteProjeto,
  Prisma,
  SituacaoCadastro,
} from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { withActiveAccount } from '../../common/utils/activeAccount';
import {
  createDeletedEmail,
  DELETED_EMAIL_DOMAIN,
  DELETED_PROFESSOR_NAME,
} from '../../common/utils/deletedAccount';
import { parseUserId } from '../../common/utils/parseUserId';
import { checkPasswordRules, SALT_ROUNDS } from '../../common/utils/password';
import { toStoredImage } from '../../common/validation/imageDataUrl';
import { toSignupStatus } from '../../common/mappers/signupStatus.mapper';
import { PrismaService } from '../../database/prisma.service';
import {
  catalogIdsOf,
  toCatalogOption,
} from '../courseCatalog/courseCatalog.options';
import { MAX_COURSE_KEYS } from '../courseCatalog/dto/courseKeys.decorator';
import { MatchQueue } from '../matchmaking/matchQueue.service';
import { SeatTracker } from '../matchmaking/seatTracker.service';
import { Notices } from '../notices/notices.service';
import { AuthService } from '../auth/auth.service';
import {
  ChangePasswordDto,
  DeleteAccountDto,
} from '../auth/dto/accessAccount.dto';
import { lockCourses, lockOrganizations } from '../projects/projects.locks';
import {
  endProjectsOnLeave,
  hideDemandsOfDeletedPartners,
  pauseProjectsOnLeave,
} from '../projects/projects.workflow';
import { AccountDto } from './dto/account.dto';
import { UpdateAccountDto } from './dto/updateAccount.dto';
import { UpdateCoursesDto } from './dto/updateCourses.dto';

const ACCOUNT_SELECT = {
  name: true,
  department: true,
  phone: true,
  photo: true,
  tutorialSeen: true,
  signupStatus: true,
  user: { select: { email: true } },
  catalogCourses: {
    select: {
      status: true,
      catalogCourse: {
        select: { key: true, code: true, name: true, programs: true },
      },
    },
    orderBy: { catalogCourse: { name: 'asc' } },
  },
} satisfies Prisma.ProfessorSelect;

type AccountRecord = Prisma.ProfessorGetPayload<{
  select: typeof ACCOUNT_SELECT;
}>;

const PROFESSOR_NOT_FOUND = 'Perfil de docente não encontrado.';

/** Cargo padrão do schema. */
const DEFAULT_ACADEMIC_ROLE = 'Docente';

@Injectable()
export class AccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notices: Notices,
    private readonly seats: SeatTracker,
    private readonly matchQueue: MatchQueue,
    private readonly authService: AuthService,
  ) {}

  async get(userId: string): Promise<AccountDto> {
    const professor = await this.prisma.professor.findUnique({
      where: { userId: parseUserId(userId) },
      select: ACCOUNT_SELECT,
    });

    // O Prisma lê o usuário numa segunda consulta: se a conta é apagada entre
    // as duas, ele chega nulo, apesar do tipo.
    if (!professor?.user) {
      throw new NotFoundException(PROFESSOR_NOT_FOUND);
    }

    return toAccountDto(professor);
  }

  async update(userId: string, dto: UpdateAccountDto): Promise<AccountDto> {
    const id = parseUserId(userId);

    return withActiveAccount(this.prisma, id, async (tx) => {
      const { count } = await tx.professor.updateMany({
        where: { userId: id },
        data: {
          name: dto.name?.trim(),
          department: dto.department?.trim(),
          phone: dto.phone?.trim(),
          photo: dto.photo === undefined ? undefined : toStoredImage(dto.photo),
          tutorialSeen: dto.tutorialSeen,
        },
      });
      if (count === 0) {
        throw new NotFoundException(PROFESSOR_NOT_FOUND);
      }
      return toAccountDto(
        await tx.professor.findUniqueOrThrow({
          where: { userId: id },
          select: ACCOUNT_SELECT,
        }),
      );
    });
  }

  /**
   * A lista é a escolha completa. Cadeira aprovada nunca sai nem muda, e a
   * conta recusada volta para análise. A trava na linha do docente impede que
   * uma aprovação gravada ao mesmo tempo seja desfeita por esta escrita.
   */
  async updateCourses(
    userId: string,
    dto: UpdateCoursesDto,
  ): Promise<AccountDto> {
    const id = parseUserId(userId);

    return withActiveAccount(this.prisma, id, async (tx) => {
      const [locked] = await tx.$queryRaw<{ id: number }[]>`
        SELECT "id" FROM "professors" WHERE "userId" = ${id} FOR UPDATE`;
      if (!locked) {
        throw new NotFoundException(PROFESSOR_NOT_FOUND);
      }
      const professorId = locked.id;

      const wantedIds = await catalogIdsOf(tx, dto.courseKeys);
      const current = await tx.professorCatalogCourse.findMany({
        where: { professorId },
        select: { catalogCourseId: true, status: true },
      });
      const approvedIds = current
        .filter((row) => row.status === SituacaoCadastro.APROVADO)
        .map((row) => row.catalogCourseId);
      const total = new Set([...wantedIds, ...approvedIds]).size;
      if (total > MAX_COURSE_KEYS) {
        throw new BadRequestException(
          `Com as cadeiras já aprovadas, o total passa de ${MAX_COURSE_KEYS}.`,
        );
      }

      await tx.professorCatalogCourse.deleteMany({
        where: {
          professorId,
          status: { not: SituacaoCadastro.APROVADO },
          catalogCourseId: { notIn: wantedIds },
        },
      });
      await tx.professorCatalogCourse.updateMany({
        where: {
          professorId,
          catalogCourseId: { in: wantedIds },
          status: SituacaoCadastro.RECUSADO,
        },
        data: { status: SituacaoCadastro.EM_ANALISE },
      });
      const known = new Set(current.map((row) => row.catalogCourseId));
      const added = wantedIds.filter(
        (catalogCourseId) => !known.has(catalogCourseId),
      );
      if (added.length > 0) {
        await tx.professorCatalogCourse.createMany({
          data: added.map((catalogCourseId) => ({
            professorId,
            catalogCourseId,
          })),
        });
      }

      await tx.professor.updateMany({
        where: { id: professorId, signupStatus: SituacaoCadastro.RECUSADO },
        data: { signupStatus: SituacaoCadastro.EM_ANALISE },
      });

      return toAccountDto(
        await tx.professor.findUniqueOrThrow({
          where: { id: professorId },
          select: ACCOUNT_SELECT,
        }),
      );
    });
  }

  async changePassword(userId: string, dto: ChangePasswordDto): Promise<void> {
    const id = parseUserId(userId);
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, passwordHash: true },
    });
    if (!user) {
      throw new NotFoundException(PROFESSOR_NOT_FOUND);
    }

    const matches = await bcrypt.compare(dto.current, user.passwordHash);
    if (!matches) {
      throw new BadRequestException('A senha atual não confere.');
    }

    checkPasswordRules(dto.next);
    if (dto.next !== dto.confirm) {
      throw new BadRequestException('As duas senhas novas não são iguais.');
    }
    if (dto.next === dto.current) {
      throw new BadRequestException(
        'A senha nova precisa ser diferente da atual.',
      );
    }

    const passwordHash = await bcrypt.hash(dto.next, SALT_ROUNDS);
    await withActiveAccount(this.prisma, user.id, (tx) =>
      tx.user.update({ where: { id: user.id }, data: { passwordHash } }),
    );
  }

  async deleteAccount(userId: string, dto: DeleteAccountDto): Promise<void> {
    const id = parseUserId(userId);

    const email = await withActiveAccount(this.prisma, id, async (tx) => {
      // Lido com a conta travada: fora daqui, ela poderia sumir entre a
      // consulta do docente e a do usuário.
      const professor = await tx.professor.findUnique({
        where: { userId: id },
        select: {
          id: true,
          userId: true,
          user: { select: { email: true } },
        },
      });
      if (!professor) {
        throw new NotFoundException(PROFESSOR_NOT_FOUND);
      }
      if (
        dto.typedEmail.trim().toLowerCase() !==
        professor.user.email.toLowerCase()
      ) {
        throw new BadRequestException(
          'Digite o e-mail da conta exatamente como aparece acima.',
        );
      }
      const announce = await this.deleteOwnRecords(tx, professor.id);

      const sharedRecords =
        (await tx.course.count({ where: { professorId: professor.id } })) +
        (await tx.demandQuestion.count({ where: { teacherId: professor.id } }));

      if (sharedRecords > 0) {
        await this.anonymize(tx, professor);
      } else {
        await tx.user.delete({ where: { id: professor.userId } });
      }
      // Depois da anonimização: quem saiu não entra na fila nem é indicado.
      await announce(`account-${professor.id}`);
      return professor.user.email;
    });

    this.authService.discardCodes(email);
  }

  /**
   * Apaga o que só interessa a quem saiu. Turma com co-docente, proposta feita
   * a uma organização e pergunta respondida também são de outra pessoa.
   * Devolve o que falta anunciar sobre os lugares que abriram.
   */
  private async deleteOwnRecords(
    tx: Prisma.TransactionClient,
    professorId: number,
  ): Promise<(cause: string) => Promise<void>> {
    const taught = await tx.course.findMany({
      where: {
        OR: [{ professorId }, { coTeachers: { some: { professorId } } }],
      },
      select: { id: true },
    });
    const courseIds = taught.map((course) => course.id);
    await lockCourses(tx, courseIds);
    await this.lockRelatedOrganizations(tx, professorId, courseIds);
    await tx.courseProfessor.deleteMany({ where: { professorId } });
    await tx.professorCatalogCourse.deleteMany({ where: { professorId } });

    // Inclui a turma cujo responsável já tinha saído e que perde aqui o último
    // co-docente: sem isso, a proposta ficaria aberta sem ninguém.
    const abandonedCourse = {
      id: { in: courseIds },
      coTeachers: { none: {} },
      OR: [
        { professorId },
        { professor: { user: { email: { endsWith: DELETED_EMAIL_DOMAIN } } } },
      ],
    } satisfies Prisma.CourseWhereInput;

    await this.matchQueue.eraseTeacher(tx, professorId, abandonedCourse);
    // Encerrar a proposta em negociação libera o lugar dela.
    const announce = await this.seats.track(tx, {
      demands: { some: { projects: { some: { course: abandonedCourse } } } },
    });
    await this.clearTexts(tx, professorId, abandonedCourse);
    const ended = await endProjectsOnLeave(
      tx,
      { course: abandonedCourse },
      ParteProjeto.DOCENTE,
    );
    for (const projectId of ended) {
      await this.notices.project(tx, projectId, 'withdrawn_by_teacher');
    }
    const paused = await pauseProjectsOnLeave(tx, { course: abandonedCourse });
    for (const projectId of paused) {
      await this.notices.project(tx, projectId, 'project_paused');
    }
    await hideDemandsOfDeletedPartners(tx, {
      projects: { some: { course: abandonedCourse } },
    });
    await tx.course.deleteMany({
      where: { ...abandonedCourse, projects: { none: {} } },
    });
    await tx.demandQuestion.deleteMany({
      where: { teacherId: professorId, answerText: null },
    });
    await tx.demandInvitation.deleteMany({ where: { professorId } });
    await tx.demandWatcher.deleteMany({ where: { professorId } });
    return announce;
  }

  /** Todas com que o docente tem algo que a exclusão vai mudar ou apagar. */
  private async lockRelatedOrganizations(
    tx: Prisma.TransactionClient,
    professorId: number,
    courseIds: number[],
  ): Promise<void> {
    const partners = await tx.partner.findMany({
      where: {
        demands: {
          some: {
            OR: [
              {
                projects: {
                  some: {
                    OR: [
                      { courseId: { in: courseIds } },
                      { messageAuthorId: professorId },
                      { endReasonAuthorId: professorId },
                    ],
                  },
                },
              },
              { questions: { some: { teacherId: professorId } } },
              { invitations: { some: { professorId } } },
              { watchers: { some: { professorId } } },
            ],
          },
        },
      },
      select: { id: true },
    });
    await lockOrganizations(
      tx,
      partners.map((partner) => partner.id),
    );
  }

  /**
   * Apaga o que o docente escreveu, em qualquer turma, e o que ficou sem leitor
   * nas que perderam o último docente.
   */
  private async clearTexts(
    tx: Prisma.TransactionClient,
    professorId: number,
    abandonedCourse: Prisma.CourseWhereInput,
  ): Promise<void> {
    const inAbandonedCourse = { course: abandonedCourse };
    await tx.project.updateMany({
      where: {
        OR: [
          { messageAuthorId: professorId },
          { messageAuthorId: null, ...inAbandonedCourse },
        ],
      },
      data: { message: null },
    });
    await tx.project.updateMany({
      where: {
        endedBy: ParteProjeto.DOCENTE,
        OR: [
          { endReasonAuthorId: professorId },
          { endReasonAuthorId: null, ...inAbandonedCourse },
        ],
      },
      data: { endReason: null },
    });
    await tx.projectMilestone.updateMany({
      where: { project: inAbandonedCourse },
      data: { note: null },
    });
    // Plano que não chegou ao SIGAA é só rascunho de quem saiu.
    await tx.proposalSection.deleteMany({
      where: {
        project: {
          ...inAbandonedCourse,
          stage: { not: EstagioProjeto.REGISTRADA },
        },
      },
    });
  }

  private async anonymize(
    tx: Prisma.TransactionClient,
    professor: { id: number; userId: number },
  ): Promise<void> {
    await tx.professor.update({
      where: { id: professor.id },
      data: {
        name: DELETED_PROFESSOR_NAME,
        phone: null,
        photo: null,
        academicRole: DEFAULT_ACADEMIC_ROLE,
      },
    });
    // A conta fica, sem dono: os avisos dela não têm mais para onde ir.
    await tx.emailNotice.deleteMany({ where: { userId: professor.userId } });
    await tx.user.update({
      where: { id: professor.userId },
      data: { email: createDeletedEmail(), passwordHash: '' },
    });
  }
}

function toAccountDto(professor: AccountRecord): AccountDto {
  const account: AccountDto = {
    name: professor.name,
    email: professor.user.email,
    department: professor.department,
    phone: professor.phone ?? '',
    tutorialSeen: professor.tutorialSeen,
    signupStatus: toSignupStatus(professor.signupStatus),
    courses: professor.catalogCourses.map(({ status, catalogCourse }) => ({
      ...toCatalogOption(catalogCourse),
      status: toSignupStatus(status),
    })),
  };

  // Sem foto, o front mostra as iniciais: o campo some em vez de vir vazio.
  if (professor.photo) {
    account.photo = professor.photo;
  }

  return account;
}
