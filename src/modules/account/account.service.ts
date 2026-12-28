import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EtapaProjeto, Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import {
  createDeletedEmail,
  DELETED_EMAIL_DOMAIN,
  DELETED_PROFESSOR_NAME,
} from '../../common/utils/deletedAccount';
import { parseUserId } from '../../common/utils/parseUserId';
import { checkPasswordRules, SALT_ROUNDS } from '../../common/utils/password';
import { toStoredImage } from '../../common/validation/imageDataUrl';
import { PrismaService } from '../../database/prisma.service';
import { AuthService } from '../auth/auth.service';
import {
  ChangePasswordDto,
  DeleteAccountDto,
} from '../auth/dto/accessAccount.dto';
import { AccountDto } from './dto/account.dto';
import { UpdateAccountDto } from './dto/updateAccount.dto';

const ACCOUNT_SELECT = {
  name: true,
  department: true,
  phone: true,
  photo: true,
  tutorialSeen: true,
  user: { select: { email: true } },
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
    private readonly authService: AuthService,
  ) {}

  async get(userId: string): Promise<AccountDto> {
    const professor = await this.prisma.professor.findUnique({
      where: { userId: parseUserId(userId) },
      select: ACCOUNT_SELECT,
    });

    if (!professor) {
      throw new NotFoundException(PROFESSOR_NOT_FOUND);
    }

    return toAccountDto(professor);
  }

  async update(userId: string, dto: UpdateAccountDto): Promise<AccountDto> {
    const where = { userId: parseUserId(userId) };

    // Confere antes de escrever: `update` em registro inexistente lançaria
    // P2025, que sairia como 500.
    const exists = await this.prisma.professor.findUnique({
      where,
      select: { id: true },
    });
    if (!exists) {
      throw new NotFoundException(PROFESSOR_NOT_FOUND);
    }

    const professor = await this.prisma.professor.update({
      where,
      data: {
        name: dto.name?.trim(),
        department: dto.department?.trim(),
        phone: dto.phone?.trim(),
        photo: dto.photo === undefined ? undefined : toStoredImage(dto.photo),
        tutorialSeen: dto.tutorialSeen,
      },
      select: ACCOUNT_SELECT,
    });

    return toAccountDto(professor);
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
    await this.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash },
    });
  }

  async deleteAccount(userId: string, dto: DeleteAccountDto): Promise<void> {
    const id = parseUserId(userId);
    const professor = await this.prisma.professor.findUnique({
      where: { userId: id },
      select: {
        id: true,
        userId: true,
        name: true,
        user: { select: { email: true } },
      },
    });

    if (!professor) {
      throw new NotFoundException(PROFESSOR_NOT_FOUND);
    }

    if (
      dto.typedEmail.trim().toLowerCase() !== professor.user.email.toLowerCase()
    ) {
      throw new BadRequestException(
        'Digite o e-mail da conta exatamente como aparece acima.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await this.deleteOwnRecords(tx, professor.id);
      await this.eraseSignatures(tx, professor.name);

      const sharedRecords =
        (await tx.course.count({ where: { professorId: professor.id } })) +
        (await tx.demandQuestion.count({ where: { teacherId: professor.id } }));

      if (sharedRecords > 0) {
        await this.anonymize(tx, professor);
      } else {
        await tx.user.delete({ where: { id: professor.userId } });
      }
    });

    this.authService.discardCodes(professor.user.email);
  }

  /**
   * Apaga o que só interessa a quem saiu. Turma com co-docente, projeto
   * registrado no SIGAA e pergunta respondida também são de outra pessoa.
   */
  private async deleteOwnRecords(
    tx: Prisma.TransactionClient,
    professorId: number,
  ): Promise<void> {
    await tx.courseProfessor.deleteMany({ where: { professorId } });

    // Inclui a turma cujo responsável já tinha saído e que perde aqui o último
    // co-docente: sem isso, a demanda ficaria presa num projeto sem ninguém.
    const abandonedCourse = {
      coTeachers: { none: {} },
      OR: [
        { professorId },
        { professor: { user: { email: { endsWith: DELETED_EMAIL_DOMAIN } } } },
      ],
    } satisfies Prisma.CourseWhereInput;

    await tx.project.deleteMany({
      where: {
        course: abandonedCourse,
        milestones: {
          none: { step: EtapaProjeto.SIGAA, doneAt: { not: null } },
        },
      },
    });
    await tx.course.deleteMany({
      where: { ...abandonedCourse, projects: { none: {} } },
    });
    // Sem co-docente, ninguém mais lê a anotação interna das etapas.
    await tx.projectMilestone.updateMany({
      where: { project: { course: abandonedCourse } },
      data: { note: null },
    });
    await tx.demandQuestion.deleteMany({
      where: { teacherId: professorId, answerText: null },
    });
    await tx.demandInvitation.deleteMany({ where: { professorId } });
    await tx.demandWatcher.deleteMany({ where: { professorId } });
  }

  /**
   * Triagem e indicação guardam o nome de quem assinou como texto, sem ligação
   * com a conta: só dá para achar pelo nome completo.
   */
  private async eraseSignatures(
    tx: Prisma.TransactionClient,
    name: string,
  ): Promise<void> {
    const signatures = [name, `${name}, L.E.I.`];

    await tx.demand.updateMany({
      where: { reviewedBy: { in: signatures } },
      data: { reviewedBy: DELETED_PROFESSOR_NAME },
    });
    await tx.demandInvitation.updateMany({
      where: { fromName: { in: signatures } },
      data: { fromName: DELETED_PROFESSOR_NAME },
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
  };

  // Sem foto, o front mostra as iniciais: o campo some em vez de vir vazio.
  if (professor.photo) {
    account.photo = professor.photo;
  }

  return account;
}
